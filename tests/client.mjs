/**
 * Browser half: load the module the way the Web module loader does, run
 * `apply()` against a stub Context, then render the registered dock entry once
 * with a real reading and walk the produced element tree.
 *
 * Nothing here touches a DOM: `createElement` returns plain objects and the
 * component tree is walked by invoking nested function components. That is
 * enough to catch a broken module contract, a missing dictionary, or a render
 * path that throws on the snapshot shape.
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

const React = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useCallback: callback => callback,
  useEffect: () => {},
  useMemo: factory => factory(),
  useRef: () => ({ current: null }),
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
}

await import(new URL('../client.js', import.meta.url).href)

if (registration === null) throw new Error('module did not register with the loader')
if (registration.id !== '@local/dsh-system-monitor') throw new Error(`unexpected module id: ${registration.id}`)

const exportsObject = registration.factory((specifier) => {
  if (specifier === 'react') return React
  if (specifier === 'react-dom') return { createPortal: node => node }
  throw new Error(`unexpected module request: ${specifier}`)
})

if (typeof exportsObject.apply !== 'function') throw new Error('module has no apply()')

const calls = []
const ctx = {
  effect(factory, label) {
    calls.push(['effect', label])
    const disposer = factory()
    if (typeof disposer !== 'function') throw new Error(`effect "${label}" returned no disposer`)
    disposer()
  },
  locale: {
    register(namespace, dictionaries) {
      calls.push(['locale.register', namespace, Object.keys(dictionaries)])
      for (const [locale, dictionary] of Object.entries(dictionaries)) {
        if (typeof dictionary !== 'object' || dictionary === null) {
          throw new Error(`dictionary for "${locale}" is not an object`)
        }
      }
      return () => calls.push(['locale.dispose', namespace])
    },
  },
  slots: {
    inject(key, callback) {
      calls.push(['slots.inject', key])
      return callback()
    },
    register(options, component) {
      calls.push(['slots.register', options.name, options.id, options.order, options.locale, typeof component])
      return () => calls.push(['slots.dispose', options.id])
    },
  },
}

exportsObject.apply(ctx)
const registrationCall = calls.find(call => call[0] === 'slots.register')
if (registrationCall === undefined) throw new Error('apply() registered no slot entry')
if (registrationCall[1] !== 'conversation.composer.dock') throw new Error(`wrong slot: ${registrationCall[1]}`)
if (registrationCall[5] !== 'function') throw new Error('slot entry is not a component')

// Render once with a sample reading and the detail panel already open.
const prepared = [SAMPLE, null, true, { top: 100, bottom: 120, left: 10, right: 200 }]
let stateIndex = 0
const statefulReact = {
  ...React,
  useState() {
    const value = prepared[stateIndex] ?? null
    stateIndex += 1
    return [value, () => {}]
  },
}
const secondExports = registration.factory((specifier) => {
  if (specifier === 'react') return statefulReact
  if (specifier === 'react-dom') return { createPortal: node => node }
  throw new Error(`unexpected module request: ${specifier}`)
})

let rendered = null
secondExports.apply({
  effect(factory) {
    const disposer = factory()
    if (typeof disposer === 'function') disposer()
  },
  locale: { register: () => () => {} },
  slots: {
    inject: (_key, callback) => callback(),
    register: (_options, component) => {
      rendered = component({ t: (key, params) => (params === undefined ? key : `${key}:${JSON.stringify(params)}`) })
      return () => {}
    },
  },
})

if (rendered === null || rendered === undefined) throw new Error('component rendered nothing')

const text = []
const walk = (node) => {
  if (node === null || node === undefined || node === false) return
  if (typeof node === 'string' || typeof node === 'number') {
    text.push(String(node))
    return
  }
  if (Array.isArray(node)) {
    for (const child of node) walk(child)
    return
  }
  if (typeof node === 'object') {
    // Nested function components are invoked the way the renderer would, so
    // panel and segment text is reachable (none of them uses hooks).
    if (typeof node.type === 'function') {
      walk(node.type({ ...(node.props ?? {}), children: node.children }))
      return
    }
    if (node.props !== null && typeof node.props === 'object') {
      for (const key of ['label', 'value', 'title']) {
        const value = node.props[key]
        if (typeof value === 'string' || typeof value === 'number') text.push(String(value))
      }
    }
    walk(node.children)
  }
}
walk(rendered)

const flat = text.join(' ')
for (const expected of ['CPU', 'GPU', 'RAM', 'NET', 'C:', 'detail.diskRead', 'detail.diskWrite', 'High Priority 3D']) {
  if (!flat.includes(expected)) {
    throw new Error(`render is missing "${expected}": ${flat.slice(0, 400)}`)
  }
}

console.log('rendered:', flat.slice(0, 240))
console.log('client module: OK')
