/**
 * Host-side system metric collection for the system-monitor plugin.
 *
 * Pure Node: no Harness imports, so the module can be exercised on its own
 * (`node -e "import('./metrics.js')"`) and unit-checked without a runtime.
 *
 * CPU, memory, and disk come from `node:os`/`node:fs` on every platform.
 * Network throughput and GPU utilization need OS counters, so each platform
 * gets a long-lived sampler: a single PowerShell loop on Windows (adapter
 * stats + nvidia-smi or GPU engine counters) and /proc/net/dev plus
 * nvidia-smi elsewhere. When a sampler cannot start, that section simply
 * reports itself unavailable instead of failing the request.
 */
import fs from 'node:fs'
import os from 'node:os'
import { execFile, spawn } from 'node:child_process'

const IS_WINDOWS = process.platform === 'win32'
const IS_LINUX = process.platform === 'linux'

/** Windows drive letters, boot letter first so `C:` survives truncation. */
const WINDOWS_LETTERS = ['C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', 'A', 'B']

const VOLUME_CACHE_MS = 120_000
const STALE_SAMPLE_MS = 6_000
/** Volume usage changes slowly; re-reading every mount costs a syscall each. */
const DISK_USAGE_CACHE_MS = 5_000
/** Stop the OS watcher after this long without a reading request. */
const IDLE_STOP_MS = 60_000

/**
 * Clamp a number into a range.
 * @param {number} value - candidate value.
 * @param {number} min - lower bound.
 * @param {number} max - upper bound.
 * @returns {number} the clamped value.
 */
function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value
}

/**
 * Round to a fixed number of decimals, dropping `-0`.
 * @param {number} value - candidate value.
 * @param {number} [digits] - fraction digits.
 * @returns {number} the rounded value.
 */
function round(value, digits = 1) {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** digits
  const rounded = Math.round(value * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

/**
 * Total jiffies of one `os.cpus()` times record.
 * @param {import('node:os').CpuInfo['times']} times - per-mode tick counts.
 * @returns {number} the sum.
 */
function timesTotal(times) {
  return times.user + times.nice + times.sys + times.idle + times.irq
}

/**
 * Incremental CPU reader: each call diffs the live tick counters against the
 * previous one, so the reported figure is the load of the elapsed window.
 * Calls closer together than 350 ms reuse the previous reading, because a
 * near-zero delta would divide noise into a meaningless percentage.
 * @returns {(now?: number) => { usage: number, perCore: number[], model: string, cores: number, speedMhz: number }} reader
 */
export function createCpuReader() {
  let previous = os.cpus().map(cpu => ({ idle: cpu.times.idle, total: timesTotal(cpu.times) }))
  let lastReading = null
  let lastAt = 0
  return function read(now = Date.now()) {
    if (lastReading !== null && now - lastAt < 350) return lastReading
    const cpus = os.cpus()
    const next = []
    const perCore = []
    let idleSum = 0
    let totalSum = 0
    for (let index = 0; index < cpus.length; index += 1) {
      const times = cpus[index].times
      const total = timesTotal(times)
      const prior = previous[index] ?? { idle: times.idle, total }
      const totalDelta = total - prior.total
      const idleDelta = times.idle - prior.idle
      const usage = totalDelta > 0 ? (1 - idleDelta / totalDelta) * 100 : 0
      perCore.push(round(clamp(usage, 0, 100)))
      idleSum += Math.max(0, idleDelta)
      totalSum += Math.max(0, totalDelta)
      next.push({ idle: times.idle, total })
    }
    previous = next
    const usage = totalSum > 0 ? (1 - idleSum / totalSum) * 100 : 0
    lastReading = {
      usage: round(clamp(usage, 0, 100)),
      perCore,
      model: (cpus[0]?.model ?? 'unknown').replace(/\s+/g, ' ').trim(),
      cores: cpus.length,
      speedMhz: cpus[0]?.speed ?? 0,
    }
    lastAt = now
    return lastReading
  }
}

/**
 * Physical memory usage.
 * @returns {{ total: number, used: number, free: number, usage: number }} bytes and a percentage.
 */
export function readMemory() {
  const total = os.totalmem()
  const free = os.freemem()
  const used = Math.max(0, total - free)
  return { total, used, free, usage: round(total > 0 ? (used / total) * 100 : 0) }
}

/**
 * Probe the mounted local volumes. Windows has no portable enumeration, so
 * every drive letter is tried and the ones with a real block count are kept;
 * the result is cached because probing is the expensive part.
 * @param {string[] | undefined} configured - explicit mount points from the row config.
 * @param {number} [now] - current epoch milliseconds, for cache expiry.
 * @returns {string[]} absolute mount points.
 */
export function listVolumes(configured, now = Date.now()) {
  if (Array.isArray(configured) && configured.length > 0) return [...configured]
  if (!IS_WINDOWS) return ['/']
  if (cachedVolumes !== null && now - cachedVolumeAt < VOLUME_CACHE_MS) return cachedVolumes
  const found = []
  for (const letter of WINDOWS_LETTERS) {
    const mount = `${letter}:\\`
    try {
      const stats = fs.statfsSync(mount)
      if (Number(stats.blocks) > 0) found.push(mount)
    } catch {
      // A letter without a mounted volume: expected, skip it.
    }
  }
  cachedVolumes = found
  cachedVolumeAt = now
  return found
}

let cachedVolumes = null
let cachedVolumeAt = 0

/**
 * Usage of every resolved volume.
 * @param {string[]} mounts - absolute mount points.
 * @param {string} bootMount - mount point shown unless the reader picks another.
 * @returns {Array<{ mount: string, label: string, total: number, used: number, free: number, usage: number, default: boolean }>} per-volume rows.
 */
export function readDisks(mounts, bootMount) {
  const rows = []
  for (const mount of mounts) {
    try {
      const stats = fs.statfsSync(mount)
      const blockSize = Number(stats.bsize)
      const total = Number(stats.blocks) * blockSize
      if (!(total > 0)) continue
      const free = Number(stats.bavail) * blockSize
      const used = Math.max(0, total - free)
      rows.push({
        mount,
        label: mount.replace(/[\\/]+$/, ''),
        total,
        used,
        free,
        usage: round((used / total) * 100),
        default: mount === bootMount,
      })
    } catch {
      // A volume that disappeared between probe and read: omit it.
    }
  }
  return rows
}

/**
 * Best guess at the boot volume.
 * @returns {string} the mount point.
 */
function primaryMountPoint() {
  if (IS_WINDOWS) {
    const systemDrive = process.env.SystemDrive
    return systemDrive !== undefined && systemDrive !== '' ? `${systemDrive}\\` : 'C:\\'
  }
  return '/'
}

// ---------------------------------------------------------------------------
// Windows sampler: one PowerShell process emits one JSON line per tick.
// ---------------------------------------------------------------------------

/**
 * The Windows sampler script, read once from the package so the PowerShell
 * source stays a real .ps1 file instead of an escaped string.
 * @returns {string} the script text.
 */
function windowsSamplerScript() {
  return fs.readFileSync(new URL('./sampler.ps1', import.meta.url), 'utf8')
}

/**
 * Normalize one parsed sampler line: arrays stay arrays and numbers stay finite.
 * @param {unknown} raw - parsed JSON value.
 * @returns {{ ts: number, net: { rx: number, tx: number, ifaces: Array<{ name: string, rx: number, tx: number }> } | null, gpu: object | null } | null} the sample, or null when unusable.
 */
function normalizeSample(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const candidate = /** @type {Record<string, unknown>} */ (raw)
  const netRaw = candidate.net
  let net = null
  if (netRaw !== null && typeof netRaw === 'object') {
    const netObject = /** @type {Record<string, unknown>} */ (netRaw)
    const ifacesRaw = netObject.ifaces
    const ifaces = Array.isArray(ifacesRaw)
      ? ifacesRaw.filter(entry => entry !== null && typeof entry === 'object')
      : ifacesRaw !== null && typeof ifacesRaw === 'object' ? [ifacesRaw] : []
    net = {
      rx: Number(netObject.rx) || 0,
      tx: Number(netObject.tx) || 0,
      ifaces: ifaces.map(entry => {
        const row = /** @type {Record<string, unknown>} */ (entry)
        return { name: String(row.name ?? ''), rx: Number(row.rx) || 0, tx: Number(row.tx) || 0 }
      }),
    }
  }
  const gpuRaw = candidate.gpu
  let gpu = null
  if (gpuRaw !== null && typeof gpuRaw === 'object') {
    const gpuObject = /** @type {Record<string, unknown>} */ (gpuRaw)
    if (gpuObject.available === true) {
      const enginesRaw = gpuObject.engines
      const engines = (Array.isArray(enginesRaw)
        ? enginesRaw
        : enginesRaw !== null && typeof enginesRaw === 'object' ? [enginesRaw] : [])
        .filter(entry => entry !== null && typeof entry === 'object')
        .map((entry) => {
          const row = /** @type {Record<string, unknown>} */ (entry)
          return { name: String(row.name ?? ''), usage: round(clamp(Number(row.usage) || 0, 0, 100)) }
        })
        .slice(0, 6)
      gpu = {
        available: true,
        name: String(gpuObject.name ?? 'GPU'),
        usage: round(clamp(Number(gpuObject.usage) || 0, 0, 100)),
        memUsedMb: round(Number(gpuObject.memUsedMb) || 0),
        memTotalMb: round(Number(gpuObject.memTotalMb) || 0),
        tempC: Number.isFinite(Number(gpuObject.tempC)) && Number(gpuObject.tempC) > 0 ? round(Number(gpuObject.tempC)) : null,
        source: String(gpuObject.source ?? 'os-counters'),
        engines,
      }
    }
  }
  const disksRaw = candidate.disks
  let disks = null
  if (disksRaw !== null && typeof disksRaw === 'object') {
    disks = {}
    for (const [label, value] of Object.entries(disksRaw)) {
      if (value === null || typeof value !== 'object') continue
      const rates = /** @type {Record<string, unknown>} */ (value)
      disks[label] = { read: Number(rates.read) || 0, write: Number(rates.write) || 0 }
    }
  }
  return { ts: Number(candidate.ts) || Date.now(), net, gpu, disks }
}

/**
 * Environment handed to the Windows sampler process.
 * The parent pid lets the script notice a Host that died without disposing
 * the plugin (app update, crash, force kill) and exit instead of sampling on
 * forever as an orphan.
 * @param {{ intervalMs: number, gpu: boolean, net: boolean }} policy - sampling policy.
 * @param {number} [parentPid] - pid of the Host process that owns the sampler.
 * @param {NodeJS.ProcessEnv} [base] - inherited environment.
 * @returns {NodeJS.ProcessEnv} the child environment.
 */
export function windowsSamplerEnv(policy, parentPid = process.pid, base = process.env) {
  return {
    ...base,
    DSH_SYSMON_PARENT_PID: String(parentPid),
    DSH_SYSMON_INTERVAL_MS: String(policy.intervalMs),
    DSH_SYSMON_GPU: policy.gpu ? '1' : '0',
    DSH_SYSMON_NET: policy.net ? '1' : '0',
  }
}

/**
 * Start the long-lived Windows PowerShell sampler.
 * @param {(sample: ReturnType<typeof normalizeSample>) => void} onSample - receives each normalized line.
 * @param {(reason: string) => void} onFailure - receives the final failure reason.
 * @param {{ intervalMs: number, gpu: boolean, net: boolean }} policy - tick period and which counters to collect.
 * @returns {() => void} stop function.
 */
function startWindowsSampler(onSample, onFailure, policy) {
  let child = null
  let buffer = ''
  let stopped = false
  let attempts = 0
  let restartTimer = null

  const killChild = () => {
    if (child === null) return
    try {
      child.kill()
    } catch {
      // Already gone.
    }
    child = null
  }

  // A host process can die without disposing the plugin (app update, crash,
  // force kill), and Windows does not take children down with their parent.
  // The sampler also watches this pid itself; this hook covers a clean exit
  // in the same process.
  const onProcessExit = () => {
    stopped = true
    if (restartTimer !== null) clearTimeout(restartTimer)
    killChild()
  }
  process.once('exit', onProcessExit)

  const start = () => {
    if (stopped) return
    attempts += 1
    let encoded
    try {
      encoded = Buffer.from(windowsSamplerScript(), 'utf16le').toString('base64')
    } catch (error) {
      onFailure(`sampler script unreadable: ${String(error)}`)
      return
    }
    try {
      child = spawn('powershell.exe', [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded,
      ], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: windowsSamplerEnv(policy),
      })
    } catch (error) {
      onFailure(`spawn failed: ${String(error)}`)
      return
    }
    buffer = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      buffer += String(chunk)
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line !== '') {
          try {
            const sample = normalizeSample(JSON.parse(line))
            if (sample !== null) {
              // A sampler that delivers is healthy again: only consecutive
              // failures count toward giving up.
              attempts = 0
              onSample(sample)
            }
          } catch {
            // A partially flushed line: drop it and wait for the next one.
          }
        }
        index = buffer.indexOf('\n')
      }
      if (buffer.length > 262_144) buffer = ''
    })
    child.stderr.on('data', () => {})
    child.on('error', (error) => {
      onFailure(`powershell error: ${String(error)}`)
    })
    child.on('exit', () => {
      child = null
      if (stopped) return
      if (attempts >= 3) {
        onFailure('powershell sampler exited')
        return
      }
      restartTimer = setTimeout(start, 2_000)
      restartTimer.unref?.()
    })
  }

  start()
  return () => {
    stopped = true
    process.removeListener('exit', onProcessExit)
    if (restartTimer !== null) clearTimeout(restartTimer)
    killChild()
  }
}

// ---------------------------------------------------------------------------
// POSIX sampler: Linux /proc/net/dev counters (delta) and optional nvidia-smi.
// ---------------------------------------------------------------------------

/**
 * Read the aggregate interface byte counters from /proc/net/dev.
 * @returns {{ rx: number, tx: number, ifaces: Array<{ name: string, rx: number, tx: number }> } | null} raw counters, or null when unavailable.
 */
function readProcNetDev() {
  try {
    const text = fs.readFileSync('/proc/net/dev', 'utf8')
    let rx = 0
    let tx = 0
    const ifaces = []
    for (const rawLine of text.split('\n').slice(2)) {
      const line = rawLine.trim()
      if (line === '') continue
      const separator = line.indexOf(':')
      if (separator < 0) continue
      const name = line.slice(0, separator).trim()
      const fields = line.slice(separator + 1).trim().split(/\s+/)
      if (fields.length < 9) continue
      const received = Number(fields[0]) || 0
      const sent = Number(fields[8]) || 0
      if (name === 'lo') continue
      rx += received
      tx += sent
      ifaces.push({ name, rx: received, tx: sent })
    }
    return { rx, tx, ifaces }
  } catch {
    return null
  }
}

/**
 * Query nvidia-smi once.
 * @param {(gpu: object | null) => void} onResult - receives the parsed GPU reading.
 * @returns {void}
 */
function queryNvidiaSmi(onResult) {
  execFile('nvidia-smi', [
    '--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu',
    '--format=csv,noheader,nounits',
  ], { timeout: 2_500 }, (error, stdout) => {
    if (error !== null || typeof stdout !== 'string') {
      onResult(null)
      return
    }
    const line = stdout.split('\n').map(entry => entry.trim()).find(entry => entry !== '')
    if (line === undefined) {
      onResult(null)
      return
    }
    const parts = line.split(',').map(part => part.trim())
    if (parts.length < 5) {
      onResult(null)
      return
    }
    const [name, usage, memUsed, memTotal, temp] = parts
    const numeric = (value) => {
      const parsed = Number.parseFloat(value)
      return Number.isFinite(parsed) ? parsed : 0
    }
    onResult({
      available: true,
      name: name || 'GPU',
      usage: round(clamp(numeric(usage), 0, 100)),
      memUsedMb: round(numeric(memUsed)),
      memTotalMb: round(numeric(memTotal)),
      tempC: numeric(temp) > 0 ? round(numeric(temp)) : null,
      source: 'nvidia-smi',
    })
  })
}

/**
 * Start the POSIX sampler: Linux interface deltas plus a periodic nvidia-smi read.
 * @param {(sample: ReturnType<typeof normalizeSample>) => void} onSample - receives each normalized sample.
 * @param {{ intervalMs: number, gpu: boolean, net: boolean }} policy - tick period and which counters to collect.
 * @returns {() => void} stop function.
 */
function startPosixSampler(onSample, policy) {
  const intervalMs = policy.intervalMs
  let previous = null
  let previousAt = Date.now()
  let gpu = null
  let tick = 0
  const netTimer = IS_LINUX && policy.net
    ? setInterval(() => {
      const counters = readProcNetDev()
      const now = Date.now()
      if (counters === null) {
        onSample({ ts: now, net: null, gpu })
        return
      }
      const elapsed = Math.max(0.2, (now - previousAt) / 1000)
      previousAt = now
      if (previous === null) {
        previous = counters
        onSample({ ts: now, net: { rx: 0, tx: 0, ifaces: [] }, gpu })
        return
      }
      const ifaces = []
      let rx = 0
      let tx = 0
      for (const iface of counters.ifaces) {
        const prior = previous.ifaces.find(entry => entry.name === iface.name)
        if (prior === undefined) continue
        const rxRate = Math.max(0, (iface.rx - prior.rx) / elapsed)
        const txRate = Math.max(0, (iface.tx - prior.tx) / elapsed)
        rx += rxRate
        tx += txRate
        if (rxRate > 0 || txRate > 0) ifaces.push({ name: iface.name, rx: Math.round(rxRate), tx: Math.round(txRate) })
      }
      previous = counters
      onSample({ ts: now, net: { rx: Math.round(rx), tx: Math.round(tx), ifaces }, gpu })
    }, intervalMs)
    : null
  /** nvidia-smi is read every third tick, the same ratio the Windows path uses. */
  const gpuTimer = setInterval(() => {
    if (!policy.gpu) return
    tick += 1
    if (tick % 3 !== 0) return
    queryNvidiaSmi((result) => {
      gpu = result
      if (netTimer === null) onSample({ ts: Date.now(), net: null, gpu })
    })
  }, intervalMs)
  netTimer?.unref?.()
  gpuTimer.unref?.()
  if (policy.gpu) {
    queryNvidiaSmi((result) => {
      gpu = result
    })
  }
  return () => {
    if (netTimer !== null) clearInterval(netTimer)
    clearInterval(gpuTimer)
  }
}

/**
 * Build one sampler for this host: the platform watcher plus the cheap
 * per-request readers.
 * @param {{ intervalMs?: number, gpu?: boolean, net?: boolean, volumes?: string[] }} [options] - sampling policy.
 * @returns {{ snapshot: () => object, dispose: () => void }} the sampler.
 */
export function createSampler(options = {}) {
  const gpuEnabled = options.gpu !== false
  const netEnabled = options.net !== false
  const intervalMs = Number.isFinite(options.intervalMs)
    ? Math.min(Math.max(Number(options.intervalMs), 500), 10_000)
    : 1000
  const policy = { intervalMs, gpu: gpuEnabled, net: netEnabled }
  const readCpu = createCpuReader()
  const primary = primaryMountPoint()
  let latest = null
  let latestAt = 0
  let failure = null
  let stopSampler = null
  let lastAccess = 0
  let diskRows = null
  let diskRowsAt = 0
  let diskRowsKey = ''

  const accept = (sample) => {
    if (sample === null) return
    latest = sample
    latestAt = Date.now()
  }

  const startSampler = () => {
    if (stopSampler !== null) return
    latest = null
    latestAt = 0
    failure = null
    stopSampler = IS_WINDOWS
      ? startWindowsSampler(accept, (reason) => {
        failure = reason
      }, policy)
      : startPosixSampler(accept, policy)
  }

  const stopWithRelease = () => {
    if (stopSampler === null) return
    try {
      stopSampler()
    } catch {
      // Nothing left to release.
    }
    stopSampler = null
  }

  // The watcher only runs while someone reads the readings: a browser that
  // closed its session stops costing a PowerShell process after the idle gap.
  const idleTimer = setInterval(() => {
    if (stopSampler !== null && Date.now() - lastAccess > IDLE_STOP_MS) {
      stopWithRelease()
      latest = null
      latestAt = 0
    }
  }, 15_000)
  idleTimer.unref?.()

  const snapshot = () => {
    const now = Date.now()
    lastAccess = now
    startSampler()
    const fresh = latest !== null && now - latestAt < STALE_SAMPLE_MS
    const mounts = listVolumes(options.volumes, now)
    const mountsKey = mounts.join('|')
    // Volume usage moves in megabytes per second at best, so the statfs probe
    // is cached; the read/write rates below still refresh every request.
    if (diskRows === null || mountsKey !== diskRowsKey || now - diskRowsAt > DISK_USAGE_CACHE_MS) {
      diskRows = readDisks(mounts, primary)
      diskRowsAt = now
      diskRowsKey = mountsKey
    }
    const rates = fresh && latest.disks !== null ? latest.disks : null
    const disks = diskRows.map((row) => {
      const volumeRates = rates === null ? undefined : rates[row.label]
      return {
        ...row,
        readBps: volumeRates === undefined ? 0 : volumeRates.read,
        writeBps: volumeRates === undefined ? 0 : volumeRates.write,
        ioAvailable: volumeRates !== undefined,
      }
    })
    const memory = readMemory()
    const cpu = readCpu(now)
    const net = !netEnabled
      ? { available: false, reason: 'disabled' }
      : fresh && latest.net !== null
        ? { available: true, rxBps: latest.net.rx, txBps: latest.net.tx, interfaces: latest.net.ifaces, at: latestAt }
        : { available: false, reason: failure ?? (latest === null ? 'starting' : 'stale') }
    const gpu = !gpuEnabled
      ? { available: false, reason: 'disabled' }
      : fresh && latest.gpu !== null
        ? latest.gpu
        : { available: false, reason: failure ?? (latest === null ? 'starting' : 'no-gpu-counters') }
    return {
      at: now,
      host: {
        platform: process.platform,
        hostname: os.hostname(),
        uptimeSec: Math.round(os.uptime()),
        cpuModel: cpu.model,
        cores: cpu.cores,
      },
      cpu: { usage: cpu.usage, perCore: cpu.perCore, speedMhz: cpu.speedMhz },
      memory,
      disks,
      network: net,
      gpu,
    }
  }

  return {
    snapshot,
    dispose: () => {
      clearInterval(idleTimer)
      stopWithRelease()
    },
  }
}
