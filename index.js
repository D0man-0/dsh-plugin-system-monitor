/**
 * System monitor: a browser-visible reading of this machine's CPU, GPU,
 * memory, network, and disk load.
 *
 * The Host half owns sampling and serves it at `GET /api/system-monitor` as
 * plain JSON on the Connection's exact Fetch route, so only an authenticated
 * owner page can read it. The Client half polls that route and draws the
 * readings in the composer dock.
 */
import { createSampler } from './metrics.js'

/** Stable Cordis plugin name. */
export const name = 'system-monitor'

/** Sampling needs the Connection's authenticated Fetch registry. */
export const inject = ['connection']

/** The absolute Fetch path the browser polls (document-relative there). */
const ROUTE_PATH = '/api/system-monitor'

/**
 * Read a bounded numeric row option.
 * @param {unknown} value - configured value.
 * @param {number} fallback - default.
 * @param {number} min - lower bound.
 * @param {number} max - upper bound.
 * @returns {number} the effective value.
 */
function boundedNumber(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(Math.max(number, min), max)
}

/**
 * Mount the sampler and its exact Fetch route.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {{ intervalMs?: number, gpu?: boolean, net?: boolean, volumes?: string[] }} [config] - row configuration.
 */
export function apply(ctx, config = {}) {
  const intervalMs = boundedNumber(config.intervalMs, 1000, 500, 10_000)
  const sampler = createSampler({
    intervalMs,
    gpu: config.gpu !== false,
    net: config.net !== false,
    volumes: Array.isArray(config.volumes) ? config.volumes.map(String) : undefined,
  })

  ctx.effect(() => () => {
    sampler.dispose()
  }, 'system-monitor: sampler')

  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => Response.json(sampler.snapshot(), {
      headers: {
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    }),
  }), 'system-monitor: readings route')
}
