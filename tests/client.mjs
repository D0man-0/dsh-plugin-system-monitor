/**
 * Browser half: load the module the way the Web module loader does, run
 * `apply()` against a stub Context, then render the registered dock entry
 * across dock widths to check the adaptive reading row.
 *
 * Nothing here touches a DOM: `createElement` returns plain objects, and a
 * tiny hook runtime gives `useState`, `useRef`, and the effects the component
 * needs, so the layout decision can be exercised without a browser.
 *
 * Run with `node tests/client.mjs`.
 */
const SAMPLE = {
  at: Date.now(),
  host: { platform: 'win32', hostname: 'DESKTOP', uptimeSec: 233531, cpuModel: 'AMD Ryzen 7 3800X 8-Core Processor', cores: 16 },
  cpu: { usage: 5.8, perCore: [14.5, 6.7, 5.2, 4.5, 2.9, 2.2, 7.4, 6.6, 0.8, 3.7, 9.6, 1.5, 13.3, 8.2, 0.7, 5.1], speedMhz: 3893 },
  memory: { total: 34277928960, used: 11305627648, free: 22972301312, usage: 33 },
  disks: [
    { mount: 'C:\\', label: 'C:', total: 255209123840, used: 198969229312, free: 56239894528, usage: 78, default: true, readBps: 63871, writeBps: 495005, ioAvailable: true },
    { mount: 'D:\\', label: 'D:', total: 1000201224192, used: 613446307840, free: 386754916352, usage: 61.3, default: false, readBps: 0, writeBps: 15967, ioAvailable: true },
  ],
  network: { available: true, rxBps: 1880, txBps: 725, interfaces: [{ name: 'Ethernet 2', rx: 1784, tx: 606 }], at: Date.now() },
  gpu: { available: true, name: 'AMD Radeon RX 5700 XT', usage: 3, memUsedMb: 1671, memTotalMb: 0, tempC: null, source: 'gpu-counters', engines: [{ name: '3D', usage: 3 }, { name: 'High Priority 3D', usage: 1 }] },
}

let registration = null
globalThis.window = {
  innerWidth: 1280,
  innerHeight: 800,
  addEventListener() {},
  removeEventListener() {},
  getComputedStyle: () => ({ display: 'flex' }),
  __ModuleLoader__: {
    load(entry) {
      registration = entry
    },
  },
}
globalThis.document = {
  body: {},
  hidden: false,
  head: { appendChild() {} },
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({ dataset: {}, remove() {} }),
  querySelector: () => null,
}

await import(new URL('../client.js', import.meta.url).href)

if (registration === null) throw new Error('module did not register with the loader')
if (registration.id !== '@local/dsh-system-monitor') throw new Error(`unexpected module id: ${registration.id}`)

/** Every mounted entry, so their effects can be cleaned up before exit. */
const mounted = []

/** Natural content width of each tier, standing in for the rendered probes. */
const PROBE_WIDTHS = { full: 530, wide: 443, medium: 294, small: 164 }

/**
 * Minimal hook runtime: enough of React to run the entry, keep its state, and
 * feed it a fake dock of a given width.
 * @param {number} dockWidth - width of the dock row this entry sits in.
 * @returns {{ react: object, slots: unknown[], render: (draw: () => any) => any, dispose: () => void }} the runtime.
 */
function createRuntime(dockWidth) {
  const slots = []
  const dock = { children: [], getBoundingClientRect: () => ({ width: dockWidth }) }
  const rootNode = { parentElement: dock, getBoundingClientRect: () => ({ width: 0 }) }
  const effects = []
  const cleanups = []
  let cursor = 0
  let refCalls = 0
  let dirty = false

  const react = {
    createElement: (type, props, ...children) => {
      // Stand in for the commit phase: measuring probes expose their width
      // through the ref the component reads right after the render.
      if (props !== null && typeof props === 'object'
        && props.className === 'dsm-pill dsm-probe'
        && props.ref !== null && typeof props.ref === 'object') {
        const width = PROBE_WIDTHS[props['data-tier']]
        props.ref.current = { getBoundingClientRect: () => ({ width: width ?? 0 }) }
      }
      return { type, props, children }
    },
    useCallback: callback => callback,
    useMemo: factory => factory(),
    useState(initial) {
      const index = cursor
      cursor += 1
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
      return [slots[index], (next) => {
        const value = typeof next === 'function' ? next(slots[index]) : next
        if (value !== slots[index]) {
          slots[index] = value
          dirty = true
        }
      }]
    },
    useRef(initial) {
      const index = cursor
      cursor += 1
      if (!(index in slots)) slots[index] = { current: refCalls === 0 ? rootNode : initial }
      refCalls += 1
      return slots[index]
    },
    useEffect(effect) {
      const index = cursor
      cursor += 1
      if (!(index in slots)) {
        slots[index] = true
        effects.push(effect)
      }
    },
    useLayoutEffect(effect) {
      const index = cursor
      cursor += 1
      if (!(index in slots)) {
        slots[index] = true
        effects.push(effect)
      }
    },
  }

  const render = (draw) => {
    let tree = null
    for (let pass = 0; pass < 6; pass += 1) {
      cursor = 0
      refCalls = 0
      dirty = false
      tree = draw()
      const queued = effects.splice(0, effects.length)
      for (const effect of queued) {
        const cleanup = effect()
        if (typeof cleanup === 'function') cleanups.push(cleanup)
      }
      if (!dirty) break
    }
    return tree
  }

  /** Run every effect cleanup, the way unmounting the entry would. */
  const dispose = () => {
    for (const cleanup of cleanups.splice(0, cleanups.length)) cleanup()
  }

  return { react, slots, render, dispose }
}

/**
 * Mount the dock entry for one dock width.
 * @param {number} dockWidth - fake dock width in pixels.
 * @param {{ open?: boolean }} [options] - seed the detail panel open.
 * @returns {any} the rendered element tree, or null when the entry hides itself.
 */
function mountAt(dockWidth, options = {}) {
  const runtime = createRuntime(dockWidth)
  mounted.push(runtime)
  runtime.slots[0] = SAMPLE
  if (options.open === true) {
    runtime.slots[2] = true
    runtime.slots[3] = { top: 100, bottom: 120, left: 10, right: 200 }
  }

  const exported = registration.factory((specifier) => {
    if (specifier === 'react') return runtime.react
    if (specifier === 'react-dom') return { createPortal: node => node }
    throw new Error(`unexpected module request: ${specifier}`)
  })

  let component = null
  exported.apply({
    effect(factory) {
      const disposer = factory()
      if (typeof disposer === 'function') disposer()
    },
    locale: { register: () => () => {} },
    slots: {
      inject: (_key, callback) => callback(),
      register: (_options, candidate) => {
        component = candidate
        return () => {}
      },
    },
  })
  if (component === null) throw new Error('apply() registered no component')
  return runtime.render(() => component({ t: key => key }))
}

/**
 * Collect the text a tree would display.
 * @param {any} tree - rendered tree.
 * @returns {string} all reachable labels and values.
 */
function textOf(tree) {
  const parts = []
  const walk = (node) => {
    if (node === null || node === undefined || node === false) return
    if (typeof node === 'string' || typeof node === 'number') {
      parts.push(String(node))
      return
    }
    if (Array.isArray(node)) {
      for (const child of node) walk(child)
      return
    }
    if (typeof node !== 'object') return
    // Measuring probes are invisible and aria-hidden: they are not part of what
    // the user sees, so their text must not count.
    if (node.props !== null && typeof node.props === 'object'
      && typeof node.props.className === 'string' && node.props.className.includes('dsm-probe')) return
    // Nested function components are invoked the way the renderer would, so
    // panel and segment text is reachable (none of them uses hooks).
    if (typeof node.type === 'function') {
      walk(node.type({ ...(node.props ?? {}), children: node.children }))
      return
    }
    if (node.props !== null && typeof node.props === 'object') {
      for (const key of ['label', 'value', 'title']) {
        const value = node.props[key]
        if (typeof value === 'string' || typeof value === 'number') parts.push(String(value))
      }
    }
    walk(node.children)
  }
  walk(tree)
  return parts.join(' ')
}

// Contract: the dock entry is registered with the locale namespace.
const moduleExports = registration.factory((specifier) => {
  if (specifier === 'react') return createRuntime(800).react
  if (specifier === 'react-dom') return { createPortal: node => node }
  throw new Error(`unexpected module request: ${specifier}`)
})
if (typeof moduleExports.apply !== 'function') throw new Error('module has no apply()')

// Wide dock with the panel open: every reading and the panel details render.
const wide = textOf(mountAt(600, { open: true }))
for (const expected of ['CPU', 'GPU', 'RAM', 'NET', 'label.disk', 'detail.diskRead', 'High Priority 3D']) {
  if (!wide.includes(expected)) throw new Error(`wide dock is missing "${expected}": ${wide.slice(0, 300)}`)
}

// A subagent-style panel narrows the dock: readings drop instead of being
// squeezed, and the tier ladder follows the probe widths above.
const wideRow = textOf(mountAt(500))
if (!wideRow.includes('label.disk')) throw new Error('wide row dropped the disk reading')

const medium = textOf(mountAt(380))
if (!medium.includes('NET')) throw new Error('medium dock dropped the network reading')
if (medium.includes('label.disk')) throw new Error('medium dock kept the disk reading')

const small = textOf(mountAt(220))
if (!small.includes('CPU') || !small.includes('RAM')) throw new Error('small dock dropped a core reading')
if (small.includes('NET') || small.includes('GPU')) throw new Error('small dock kept an optional reading')

const hidden = textOf(mountAt(150))
if (hidden.trim() !== '') throw new Error(`narrow dock still shows a reading: ${hidden}`)

// Unmount every mounted entry so their polling intervals stop.
for (const runtime of mounted) runtime.dispose()

console.log('wide:', wide.slice(0, 120))
console.log('medium:', medium.slice(0, 80))
console.log('small:', small.slice(0, 60))
console.log('client module: OK')
