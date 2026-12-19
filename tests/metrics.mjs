/**
 * Sampler: build a sampler on this machine, wait for one interval, and check
 * the snapshot it produces. Assertions are structural, so the test passes on a
 * machine where the OS counters are unavailable (network and GPU then report
 * themselves unavailable rather than failing).
 *
 * Run with `node tests/metrics.mjs`.
 */
import { readFileSync } from 'node:fs'
import { createSampler, listVolumes, readDisks, readMemory, windowsSamplerEnv } from '../metrics.js'

const memory = readMemory()
if (!(memory.total > 0)) throw new Error('memory total is zero')
if (memory.used + memory.free !== memory.total) throw new Error('memory figures do not add up')
if (!(memory.usage > 0 && memory.usage <= 100)) throw new Error(`implausible memory usage: ${memory.usage}`)

const mounts = listVolumes()
if (mounts.length === 0) throw new Error('no local volume was detected')
const disks = readDisks(mounts, mounts[0])
if (disks.length === 0) throw new Error('no volume reported usage')
if (!disks[0].default) throw new Error('the boot volume is not marked as default')
if (!(disks[0].total > 0) || disks[0].used > disks[0].total) throw new Error('implausible volume totals')

const sampler = createSampler({ intervalMs: 1000 })
const snapshot = await new Promise((resolve) => {
  // One interval is enough for the platform watcher to deliver a sample.
  setTimeout(() => resolve(sampler.snapshot()), 1600)
})
sampler.dispose()

for (const key of ['at', 'host', 'cpu', 'memory', 'disks', 'network', 'gpu']) {
  if (!(key in snapshot)) throw new Error(`snapshot is missing "${key}"`)
}
if (!(snapshot.cpu.usage >= 0 && snapshot.cpu.usage <= 100)) {
  throw new Error(`implausible cpu usage: ${snapshot.cpu.usage}`)
}
if (snapshot.cpu.perCore.length !== snapshot.host.cores) {
  throw new Error('per-core readings do not match the core count')
}
for (const disk of snapshot.disks) {
  if (typeof disk.readBps !== 'number' || typeof disk.writeBps !== 'number') {
    throw new Error(`disk ${disk.label} has no rate fields`)
  }
  if (typeof disk.ioAvailable !== 'boolean') throw new Error(`disk ${disk.label} has no io flag`)
}
if (typeof snapshot.network.available !== 'boolean') throw new Error('network has no availability flag')
if (typeof snapshot.gpu.available !== 'boolean') throw new Error('gpu has no availability flag')
if (snapshot.gpu.available && !Array.isArray(snapshot.gpu.engines)) {
  throw new Error('gpu reading carries no engine breakdown')
}

console.log('cpu:', `${snapshot.cpu.usage}%`, 'cores:', snapshot.host.cores)
console.log('memory:', `${snapshot.memory.usage}%`)
console.log('disks:', snapshot.disks.map(disk => `${disk.label} ${disk.ioAvailable ? `${disk.readBps}/${disk.writeBps} B/s` : 'no rates'}`).join(', '))
console.log('network:', snapshot.network.available ? 'available' : `unavailable (${snapshot.network.reason})`)
console.log('gpu:', snapshot.gpu.available ? `${snapshot.gpu.name} ${snapshot.gpu.usage}%` : `unavailable (${snapshot.gpu.reason})`)

// Disabled sections must report themselves disabled, and the policy must reach
// the platform watcher rather than only hiding the fields.
const quiet = createSampler({ gpu: false, net: false, intervalMs: 2000 })
const quietSnapshot = quiet.snapshot()
quiet.dispose()
if (quietSnapshot.gpu.reason !== 'disabled') throw new Error('gpu:false did not disable the reading')
if (quietSnapshot.network.reason !== 'disabled') throw new Error('net:false did not disable the reading')
if (!(quietSnapshot.disks.length > 0)) throw new Error('disabling gpu/net dropped the disk readings')

console.log('disabled readings: OK')

// The Windows sampler must be told its parent pid, and the script must check
// it: a Host that dies without disposing the plugin would otherwise leave the
// PowerShell process sampling forever (an orphan that keeps burning CPU).
const env = windowsSamplerEnv({ intervalMs: 2000, gpu: false, net: true }, 4242, { PATH: 'x' })
if (env.DSH_SYSMON_PARENT_PID !== '4242') throw new Error('parent pid is not passed to the sampler')
if (env.DSH_SYSMON_INTERVAL_MS !== '2000') throw new Error('interval is not passed to the sampler')
if (env.DSH_SYSMON_GPU !== '0' || env.DSH_SYSMON_NET !== '1') throw new Error('gpu/net policy is not passed')
if (env.PATH !== 'x') throw new Error('the inherited environment is dropped')

const script = readFileSync(new URL('../sampler.ps1', import.meta.url), 'utf8')
for (const marker of ['DSH_SYSMON_PARENT_PID', 'Test-ParentAlive', 'GetProcessById']) {
  if (!script.includes(marker)) throw new Error(`sampler.ps1 lost its parent-liveness check: ${marker}`)
}
console.log('parent liveness: OK')
console.log('sampler: OK')
