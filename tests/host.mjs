/**
 * Host half: mount the plugin on a stub Context and read the Fetch route it
 * registers, so the JSON the browser receives is checked without a running
 * Harness.
 *
 * Run with `node tests/host.mjs`.
 */
import { apply } from '../index.js'

const effects = []
let route = null

const ctx = {
  effect(factory, label) {
    effects.push(label)
    const disposer = factory()
    if (typeof disposer !== 'function') throw new Error(`effect "${label}" returned no disposer`)
    return disposer
  },
  connection: {
    fetch: {
      register(candidate) {
        route = candidate
        return async () => {}
      },
    },
  },
}

apply(ctx, {})

if (route === null) throw new Error('apply() registered no Fetch route')
if (route.path !== '/api/system-monitor') throw new Error(`unexpected route path: ${route.path}`)
if (!route.methods.includes('GET')) throw new Error('route does not accept GET')

const response = await route.fetch(new Request('http://127.0.0.1/api/system-monitor'))
if (!response.ok) throw new Error(`route answered ${response.status}`)
if (response.headers.get('cache-control') !== 'no-store') throw new Error('readings are cacheable')

const body = await response.json()
for (const key of ['at', 'host', 'cpu', 'memory', 'disks', 'network', 'gpu']) {
  if (!(key in body)) throw new Error(`snapshot is missing "${key}"`)
}
if (!Number.isFinite(body.cpu.usage) || body.cpu.usage < 0 || body.cpu.usage > 100) {
  throw new Error(`implausible cpu usage: ${body.cpu.usage}`)
}
if (!Array.isArray(body.cpu.perCore) || body.cpu.perCore.length !== body.host.cores) {
  throw new Error('per-core readings do not match the core count')
}
if (!Number.isFinite(body.memory.usage) || body.memory.usage <= 0 || body.memory.usage > 100) {
  throw new Error(`implausible memory usage: ${body.memory.usage}`)
}
if (!Array.isArray(body.disks) || body.disks.length === 0) throw new Error('no disks reported')
if (!body.disks.some(disk => disk.default === true)) throw new Error('no disk is marked as the default')
for (const disk of body.disks) {
  for (const key of ['mount', 'label', 'total', 'used', 'usage', 'default', 'readBps', 'writeBps', 'ioAvailable']) {
    if (!(key in disk)) throw new Error(`disk row is missing "${key}"`)
  }
  if (typeof disk.usage !== 'number' || disk.usage < 0 || disk.usage > 100) {
    throw new Error(`implausible disk usage on ${disk.label}: ${disk.usage}`)
  }
}
for (const key of ['network', 'gpu']) {
  if (typeof body[key].available !== 'boolean') throw new Error(`${key} has no availability flag`)
}
if (body.gpu.available === true && !Array.isArray(body.gpu.engines)) {
  throw new Error('gpu reading carries no engine breakdown')
}

console.log('effects:', effects.join(' | '))
console.log('disks:', body.disks.map(disk => disk.label).join(' '))
console.log('host route: OK')
