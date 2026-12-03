/**
 * System monitor, browser half.
 *
 * One `conversation.composer.dock` entry: a compact row of load readings
 * (CPU, GPU, RAM, NET, disk) below the composer card, opening a detail panel
 * with per-core, per-volume, per-interface, and GPU figures.
 *
 * Readings arrive from the Host route `api/system-monitor` (the document-
 * relative form of the Connection exact Fetch path), polled once a second
 * while the page is visible.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-system-monitor',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } = React
    const h = React.createElement

    const NS = 'systemMonitor'
    const ROUTE = 'api/system-monitor'
    const POLL_MS = 1000
    const WARN_AT = 70
    const CRITICAL_AT = 90
    const DISK_STORAGE_KEY = 'dsh.system-monitor.disk'

    const en = {
      'pill.aria': 'System load',
      'pill.hint': 'Open system load details',
      'label.disk': 'DISK',
      'state.offline': 'offline',
      'state.starting': 'starting',
      'state.unavailable': 'unavailable',
      'detail.aria': 'System load details',
      'detail.title': 'System load',
      'detail.close': 'Close',
      'detail.cpu': 'CPU',
      'detail.memory': 'Memory',
      'detail.gpu': 'GPU',
      'detail.network': 'Network',
      'detail.disk': 'Disks',
      'detail.cores': '{count} cores',
      'detail.speed': '{value} MHz',
      'detail.uptime': 'Uptime',
      'detail.used': 'Used',
      'detail.free': 'Free',
      'detail.total': 'Total',
      'detail.down': 'Down',
      'detail.up': 'Up',
      'detail.vram': 'Dedicated memory',
      'detail.temp': 'Temperature',
      'detail.diskRead': 'Read',
      'detail.diskWrite': 'Write',
      'detail.diskIoMissing': 'This volume does not report read and write rates.',
      'detail.diskPick': 'Show this volume in the composer row',
      'detail.gpuMissing': 'This system does not report GPU load.',
      'detail.netMissing': 'This system does not report network throughput.',
      'detail.updated': 'Updated',
    }

    const ru = {
      'pill.aria': 'Загрузка системы',
      'pill.hint': 'Подробности загрузки системы',
      'label.disk': 'ДИСК',
      'state.offline': 'нет связи',
      'state.starting': 'запуск',
      'state.unavailable': 'недоступно',
      'detail.aria': 'Загрузка системы',
      'detail.title': 'Загрузка системы',
      'detail.close': 'Закрыть',
      'detail.cpu': 'Процессор',
      'detail.memory': 'Память',
      'detail.gpu': 'Видеокарта',
      'detail.network': 'Сеть',
      'detail.disk': 'Диски',
      'detail.cores': 'ядер: {count}',
      'detail.speed': '{value} МГц',
      'detail.uptime': 'Время работы',
      'detail.used': 'Занято',
      'detail.free': 'Свободно',
      'detail.total': 'Всего',
      'detail.down': 'Приём',
      'detail.up': 'Передача',
      'detail.vram': 'Видеопамять',
      'detail.temp': 'Температура',
      'detail.diskRead': 'Чтение',
      'detail.diskWrite': 'Запись',
      'detail.diskIoMissing': 'Этот том не сообщает скорость чтения и записи.',
      'detail.diskPick': 'Показывать этот том в строке под полем ввода',
      'detail.gpuMissing': 'Система не сообщает загрузку видеокарты.',
      'detail.netMissing': 'Система не сообщает сетевой трафик.',
      'detail.updated': 'Обновлено',
    }

    const CSS = `
.dsm-root{display:inline-flex;position:relative;flex:0 1 auto;min-width:0;max-width:100%;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px))}
.dsm-probe{position:absolute;left:0;top:0;visibility:hidden;pointer-events:none;max-width:none!important;overflow:visible!important;flex:none}
.dsm-pill{display:inline-flex;align-items:center;flex-wrap:nowrap;gap:10px;box-sizing:border-box;max-width:100%;min-width:0;overflow:hidden;padding:1px 8px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-variant-numeric:tabular-nums;line-height:inherit;white-space:nowrap;cursor:pointer}
.dsm-pill[aria-expanded='true']{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.dsm-pill:disabled{cursor:default}
@media (hover:hover){.dsm-pill:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}}
.dsm-glyph{display:inline-flex;align-items:center;justify-content:center;flex:none;width:14px;height:14px}
.dsm-glyph svg{display:block;width:14px;height:14px}
.dsm-seg{display:inline-flex;align-items:center;gap:5px;min-width:0;flex:0 0 auto}
.dsm-seg-label{color:var(--dsw-alias-label-tertiary)}
.dsm-bar{position:relative;display:inline-block;width:26px;height:3px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);overflow:hidden;flex:none}
.dsm-bar-fill{position:absolute;top:0;bottom:0;left:0;border-radius:999px;background:var(--dsw-alias-label-tertiary);transition:width .4s ease}
.dsm-bar-fill.dsm-warn{background:var(--dsw-alias-state-warn-primary)}
.dsm-bar-fill.dsm-critical{background:var(--dsw-alias-state-error-primary)}
.dsm-value{color:var(--dsw-alias-label-secondary)}
.dsm-seg[data-empty='true'] .dsm-value{color:var(--dsw-alias-label-tertiary)}
.dsm-panel{position:fixed;z-index:1100;box-sizing:border-box;width:max-content;min-width:min(320px,calc(100vw - 24px));max-width:min(380px,calc(100vw - 24px));padding:14px 16px;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:default;max-height:min(70dvh,540px);overflow-x:hidden;overflow-y:auto;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}
.dsm-head{display:flex;align-items:baseline;justify-content:space-between;gap:16px;margin-bottom:8px;color:var(--dsw-alias-label-primary);font-weight:500}
.dsm-head-value{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary);font-weight:400}
.dsm-rule{margin:0;border-top:.5px solid var(--dsw-alias-border-l2)}
.dsm-body{display:flex;flex-direction:column;gap:0}
.dsm-section{display:flex;flex-direction:column;gap:6px;padding:10px 0}
.dsm-section:first-child{padding-top:10px}
.dsm-section:last-child{padding-bottom:0}
.dsm-section-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;color:var(--dsw-alias-label-tertiary)}
.dsm-section-head strong{color:var(--dsw-alias-label-primary);font-weight:500}
.dsm-section-value{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.dsm-rows{display:grid;grid-template-columns:minmax(58px,auto) minmax(0,1fr);gap:4px 16px;margin:0}
.dsm-rows dt{min-width:0;margin:0;color:var(--dsw-alias-label-tertiary)}
.dsm-rows dd{min-width:0;margin:0;text-align:right;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dsm-muted{color:var(--dsw-alias-label-tertiary)}
.dsm-cores{display:flex;align-items:flex-end;gap:3px;margin-top:2px;height:16px}
.dsm-core{position:relative;flex:1 1 0;min-width:3px;height:100%;border-radius:2px;background:var(--dsw-alias-interactive-bg-hover);overflow:hidden}
.dsm-core-fill{position:absolute;left:0;right:0;bottom:0;border-radius:2px;background:var(--dsw-alias-label-tertiary)}
.dsm-core-fill.dsm-warn{background:var(--dsw-alias-state-warn-primary)}
.dsm-core-fill.dsm-critical{background:var(--dsw-alias-state-error-primary)}
.dsm-meter{position:relative;height:4px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);overflow:hidden}
.dsm-meter-fill{position:absolute;top:0;bottom:0;left:0;border-radius:999px;background:var(--dsw-alias-label-tertiary);transition:width .4s ease}
.dsm-meter-fill.dsm-warn{background:var(--dsw-alias-state-warn-primary)}
.dsm-meter-fill.dsm-critical{background:var(--dsw-alias-state-error-primary)}
.dsm-disk{display:flex;flex-direction:column;gap:4px;box-sizing:border-box;width:100%;padding:6px 8px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dsm-disk + .dsm-disk{margin-top:2px}
.dsm-disk[aria-pressed='true']{background:var(--dsw-alias-interactive-bg-hover)}
@media (hover:hover){.dsm-disk:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.dsm-disk-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.dsm-disk-name{color:var(--dsw-alias-label-secondary);font-weight:500}
.dsm-disk-value{color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.dsm-disk-io{color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
`

    const STYLE_KEY = '@local/dsh-system-monitor/monitor.css'

    /** Mount the stylesheet once for any number of entries. */
    function ensureStyles() {
      if (typeof document === 'undefined') return null
      if (document.querySelector(`style[data-plugin-css="${STYLE_KEY}"]`) !== null) return null
      const tag = document.createElement('style')
      tag.dataset.plugin = '@local/dsh-system-monitor'
      tag.dataset.pluginCss = STYLE_KEY
      tag.textContent = CSS
      document.head.appendChild(tag)
      return tag
    }

    const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

    /**
     * Human byte size.
     * @param {number} bytes - byte count.
     * @returns {string} display text such as "1.2 GB".
     */
    function formatBytes(bytes) {
      let value = Number(bytes) || 0
      if (value < 0) value = 0
      let unit = 0
      while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
        value /= 1024
        unit += 1
      }
      const digits = unit === 0 || value >= 100 ? 0 : 1
      return `${value.toFixed(digits)} ${BYTE_UNITS[unit]}`
    }

    /**
     * Compact byte size for the tight pill row ("1.2M").
     * @param {number} bytes - byte count.
     * @returns {string} display text.
     */
    function formatBytesCompact(bytes) {
      let value = Number(bytes) || 0
      if (value < 0) value = 0
      let unit = 0
      while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
        value /= 1024
        unit += 1
      }
      const digits = unit === 0 || value >= 100 ? 0 : 1
      const suffix = unit === 0 ? 'B' : BYTE_UNITS[unit].charAt(0)
      return `${value.toFixed(digits)}${suffix}`
    }

    /**
     * Severity class for a load percentage.
     * @param {number} percent - load in percent.
     * @returns {string} '' | 'dsm-warn' | 'dsm-critical'.
     */
    function severity(percent) {
      if (!Number.isFinite(percent)) return ''
      if (percent >= CRITICAL_AT) return 'dsm-critical'
      if (percent >= WARN_AT) return 'dsm-warn'
      return ''
    }

    /**
     * The volume the compact reading shows: the reader's choice when it still
     * exists, otherwise the boot volume, otherwise the first one.
     * @param {Array<{ label?: string, default?: boolean }>} disks - host disk rows.
     * @param {string | null} preferred - remembered volume label.
     * @returns {any} the chosen row.
     */
    function pickDisk(disks, preferred) {
      if (!Array.isArray(disks) || disks.length === 0) return null
      if (preferred !== null) {
        const remembered = disks.find(disk => disk.label === preferred)
        if (remembered !== undefined) return remembered
      }
      return disks.find(disk => disk.default === true) ?? disks[0]
    }

    /**
     * Remembered volume label for the compact reading.
     * @returns {string | null} the stored label, or null.
     */
    function readPreferredDisk() {
      try {
        const stored = window.localStorage.getItem(DISK_STORAGE_KEY)
        return typeof stored === 'string' && stored !== '' ? stored : null
      } catch {
        return null
      }
    }

    /**
     * Persist the volume label behind the compact reading.
     * @param {string} label - volume label such as "D:".
     * @returns {void}
     */
    function writePreferredDisk(label) {
      try {
        window.localStorage.setItem(DISK_STORAGE_KEY, label)
      } catch {
        // Private mode or a blocked storage partition: the choice stays in memory.
      }
    }

    /**
     * Uptime as a short duration.
     * @param {number} seconds - uptime in seconds.
     * @returns {string} display text.
     */
    function formatUptime(seconds) {
      const total = Math.max(0, Math.round(Number(seconds) || 0))
      const days = Math.floor(total / 86_400)
      const hours = Math.floor((total % 86_400) / 3_600)
      const minutes = Math.floor((total % 3_600) / 60)
      if (days > 0) return `${days}d ${hours}h`
      if (hours > 0) return `${hours}h ${minutes}m`
      return `${minutes}m`
    }

    /** Title-bar glyph: a small pulse trace. */
    function Glyph() {
      return h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M1.5 8.5h2.2l1.4-3.6 2.3 6.2 1.7-4.3 1.2 2.1h2.2',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }))
    }

    /**
     * One reading inside the pill row.
     * @param {{ label: string, value: string, ratio: number | null, empty?: boolean, bars?: boolean }} props - reading.
     * @returns {any} the segment.
     */
    function Segment({ label, value, ratio, empty, bars }) {
      const level = ratio === null ? '' : severity(ratio * 100)
      return h('span', { className: 'dsm-seg', 'data-empty': empty === true ? 'true' : undefined },
        h('span', { className: 'dsm-seg-label' }, label),
        ratio === null || bars === false ? null : h('span', { className: 'dsm-bar', 'aria-hidden': true },
          h('span', {
            className: `dsm-bar-fill${level === '' ? '' : ` ${level}`}`,
            style: { width: `${Math.max(0, Math.min(100, ratio * 100)).toFixed(1)}%` },
          })),
        h('span', { className: 'dsm-value' }, value))
    }

    /**
     * Detail panel body: one section per component.
     * @param {{ stats: any, selectedDisk: string, onSelectDisk: (label: string) => void, t: (key: string, params?: object) => string }} props - panel inputs.
     * @returns {any} the panel content.
     */
    function DetailPanel({ stats, selectedDisk, onSelectDisk, t }) {
      const cpu = stats.cpu
      const memory = stats.memory
      const gpu = stats.gpu
      const network = stats.network
      const disks = Array.isArray(stats.disks) ? stats.disks : []
      const diskUsed = disks.reduce((sum, disk) => sum + (Number(disk.used) || 0), 0)
      const cores = Array.isArray(cpu.perCore) ? cpu.perCore : []

      const sections = []

      sections.push(h('section', { className: 'dsm-section', key: 'cpu' },
        h('div', { className: 'dsm-section-head' },
          h('strong', null, t('detail.cpu')),
          h('span', { className: 'dsm-section-value' }, `${Math.round(cpu.usage)}%`)),
        h('div', { className: 'dsm-meter', 'aria-hidden': true },
          h('div', {
            className: `dsm-meter-fill${severity(cpu.usage) === '' ? '' : ` ${severity(cpu.usage)}`}`,
            style: { width: `${Math.min(100, Math.max(0, cpu.usage)).toFixed(1)}%` },
          })),
        h('dl', { className: 'dsm-rows' },
          h('dt', null, t('detail.cores', { count: stats.host.cores })),
          h('dd', null, stats.host.cpuModel),
          h('dt', null, t('detail.uptime')),
          h('dd', null, formatUptime(stats.host.uptimeSec))),
        cores.length > 0
          ? h('div', { className: 'dsm-cores', 'aria-hidden': true },
            cores.map((percent, index) => h('span', { className: 'dsm-core', key: index },
              h('span', {
                className: `dsm-core-fill${severity(percent) === '' ? '' : ` ${severity(percent)}`}`,
                style: { height: `${Math.max(3, Math.min(100, percent)).toFixed(0)}%` },
              }))))
          : null))

      sections.push(h('section', { className: 'dsm-section', key: 'memory' },
        h('div', { className: 'dsm-section-head' },
          h('strong', null, t('detail.memory')),
          h('span', { className: 'dsm-section-value' }, `${Math.round(memory.usage)}%`)),
        h('div', { className: 'dsm-meter', 'aria-hidden': true },
          h('div', {
            className: `dsm-meter-fill${severity(memory.usage) === '' ? '' : ` ${severity(memory.usage)}`}`,
            style: { width: `${Math.min(100, Math.max(0, memory.usage)).toFixed(1)}%` },
          })),
        h('dl', { className: 'dsm-rows' },
          h('dt', null, t('detail.used')),
          h('dd', null, formatBytes(memory.used)),
          h('dt', null, t('detail.total')),
          h('dd', null, formatBytes(memory.total)))))

      const gpuRows = []
      if (gpu.available === true) {
        gpuRows.push([gpu.name, gpu.source === 'nvidia-smi' ? 'nvidia-smi' : 'os counters'])
        if (gpu.memUsedMb > 0) {
          gpuRows.push([t('detail.vram'), gpu.memTotalMb > 0
            ? `${formatBytes(gpu.memUsedMb * 1024 * 1024)} / ${formatBytes(gpu.memTotalMb * 1024 * 1024)}`
            : formatBytes(gpu.memUsedMb * 1024 * 1024)])
        }
        if (gpu.tempC !== null && gpu.tempC !== undefined) {
          gpuRows.push([t('detail.temp'), `${Math.round(gpu.tempC)} °C`])
        }
        for (const engine of Array.isArray(gpu.engines) ? gpu.engines : []) {
          gpuRows.push([engine.name, `${Math.round(engine.usage * 10) / 10}%`])
        }
      }

      sections.push(h('section', { className: 'dsm-section', key: 'gpu' },
        h('div', { className: 'dsm-section-head' },
          h('strong', null, t('detail.gpu')),
          h('span', { className: 'dsm-section-value' },
            gpu.available === true ? `${Math.round(gpu.usage * 10) / 10}%` : t('state.unavailable'))),
        gpu.available === true
          ? h('dl', { className: 'dsm-rows' },
            gpuRows.flatMap(([label, value], index) => [
              h('dt', { key: `dt-${index}` }, label),
              h('dd', { key: `dd-${index}` }, value),
            ]))
          : h('div', { className: 'dsm-muted' }, t('detail.gpuMissing'))))

      sections.push(h('section', { className: 'dsm-section', key: 'network' },
        h('div', { className: 'dsm-section-head' },
          h('strong', null, t('detail.network')),
          h('span', { className: 'dsm-section-value' },
            network.available === true ? `${formatBytes(network.rxBps + network.txBps)}/s` : t('state.unavailable'))),
        network.available === true
          ? h('dl', { className: 'dsm-rows' },
            h('dt', null, t('detail.down')),
            h('dd', null, `${formatBytes(network.rxBps)}/s`),
            h('dt', null, t('detail.up')),
            h('dd', null, `${formatBytes(network.txBps)}/s`),
            Array.isArray(network.interfaces) && network.interfaces.length > 0
              ? network.interfaces.map((iface, index) => h('dt', { key: `dt-${index}` }, iface.name))
              : null,
            Array.isArray(network.interfaces) && network.interfaces.length > 0
              ? network.interfaces.map((iface, index) => h('dd', { key: `dd-${index}` },
                `${formatBytesCompact(iface.rx)}/s ↓ ${formatBytesCompact(iface.tx)}/s ↑`))
              : null)
          : h('div', { className: 'dsm-muted' }, t('detail.netMissing'))))

      sections.push(h('section', { className: 'dsm-section', key: 'disk' },
        h('div', { className: 'dsm-section-head' },
          h('strong', null, t('detail.disk')),
          h('span', { className: 'dsm-section-value' }, disks.length > 0 ? formatBytes(diskUsed) : t('state.unavailable'))),
        disks.length > 0
          ? disks.map(disk => h('button', {
            type: 'button',
            className: 'dsm-disk',
            key: disk.mount,
            'aria-pressed': disk.label === selectedDisk,
            title: t('detail.diskPick'),
            onClick: () => onSelectDisk(disk.label),
          },
            h('div', { className: 'dsm-disk-head' },
              h('span', { className: 'dsm-disk-name' }, disk.label),
              h('span', { className: 'dsm-disk-value' },
                `${Math.round(disk.usage)}% · ${formatBytes(disk.used)} / ${formatBytes(disk.total)}`)),
            h('div', { className: 'dsm-meter', 'aria-hidden': true },
              h('div', {
                className: `dsm-meter-fill${severity(disk.usage) === '' ? '' : ` ${severity(disk.usage)}`}`,
                style: { width: `${Math.min(100, Math.max(0, disk.usage)).toFixed(1)}%` },
              })),
            h('div', { className: 'dsm-disk-io' },
              disk.ioAvailable === true
                ? `${t('detail.diskRead')} ${formatBytes(disk.readBps)}/s · ${t('detail.diskWrite')} ${formatBytes(disk.writeBps)}/s`
                : t('detail.diskIoMissing'))))
          : h('div', { className: 'dsm-muted' }, t('state.unavailable'))))

      return h('div', null,
        h('div', { className: 'dsm-head' },
          h('span', null, t('detail.title')),
          h('span', { className: 'dsm-head-value' }, stats.host.hostname)),
        h('div', { className: 'dsm-rule', 'aria-hidden': true }),
        h('div', { className: 'dsm-body' }, sections))
    }

    /**
     * Readings shown at one tier, widest first. Each tier is a strict suffix of
     * the one above, so the row only ever loses readings, never reorders them.
     */
    const TIERS = ['full', 'wide', 'medium', 'small']

    /**
     * Build the readings for one tier.
     * @param {string} tier - layout tier.
     * @param {any} stats - host reading.
     * @param {(key: string, params?: object) => string} t - translate function.
     * @param {string | null} preferredDisk - remembered volume label.
     * @returns {{ segments: any[], selectedDiskLabel: string }} the row content.
     */
    function buildSegments(tier, stats, t, preferredDisk) {
      const bars = tier === 'full'
      const showGpu = tier === 'full' || tier === 'wide' || tier === 'medium'
      const showNet = tier !== 'small'
      const showDisk = tier === 'full' || tier === 'wide'
      const disk = pickDisk(stats.disks, preferredDisk)
      const segments = [
        h(Segment, { key: 'cpu', bars, label: 'CPU', value: `${Math.round(stats.cpu.usage)}%`, ratio: stats.cpu.usage / 100 }),
      ]
      if (showGpu) {
        segments.push(h(Segment, {
          key: 'gpu',
          bars,
          label: 'GPU',
          value: stats.gpu.available === true ? `${Math.round(stats.gpu.usage)}%` : '—',
          ratio: stats.gpu.available === true ? stats.gpu.usage / 100 : null,
          empty: stats.gpu.available !== true,
        }))
      }
      segments.push(h(Segment, { key: 'ram', bars, label: 'RAM', value: `${Math.round(stats.memory.usage)}%`, ratio: stats.memory.usage / 100 }))
      if (showNet) {
        segments.push(h(Segment, {
          key: 'net',
          bars,
          label: 'NET',
          value: stats.network.available === true
            ? `${formatBytesCompact(stats.network.rxBps + stats.network.txBps)}/s`
            : '—',
          ratio: null,
          empty: stats.network.available !== true,
        }))
      }
      if (showDisk) {
        segments.push(h(Segment, {
          key: 'disk',
          bars,
          label: t('label.disk'),
          value: disk === null
            ? '—'
            : disk.ioAvailable === true
              ? `${disk.label} ↓${formatBytesCompact(disk.readBps)} ↑${formatBytesCompact(disk.writeBps)}`
              : `${disk.label} ${Math.round(disk.usage)}%`,
          ratio: null,
          empty: disk === null,
        }))
      }
      return { segments, selectedDiskLabel: disk === null ? '' : disk.label }
    }

    /**
     * The flex row this entry is laid out in: the renderer wraps every outlet
     * in a `display: contents` anchor, so walk out of those wrappers.
     * @param {HTMLElement} node - this entry's root element.
     * @returns {HTMLElement | null} the row container.
     */
    function readingRow(node) {
      let element = node.parentElement
      while (element !== null && window.getComputedStyle(element).display === 'contents') {
        element = element.parentElement
      }
      return element
    }

    /**
     * Flex items of a row, looking through `display: contents` wrappers.
     * @param {HTMLElement} container - row container.
     * @param {HTMLElement[]} [into] - accumulator.
     * @returns {HTMLElement[]} the laid-out items.
     */
    function layoutItems(container, into = []) {
      for (const child of container.children) {
        const display = window.getComputedStyle(child).display
        if (display === 'contents') {
          layoutItems(child, into)
          continue
        }
        if (display === 'none') continue
        into.push(child)
      }
      return into
    }

    /**
     * Composer-dock entry: compact readings plus their detail panel.
     * @param {{ t: (key: string, params?: object) => string }} props - slot inputs.
     * @returns {any} the element.
     */
    function SystemMonitor({ t }) {
      const [stats, setStats] = useState(null)
      const [error, setError] = useState(null)
      const [open, setOpen] = useState(false)
      const [anchor, setAnchor] = useState(null)
      const [preferredDisk, setPreferredDisk] = useState(readPreferredDisk)
      const [tier, setTier] = useState('wide')
      const rootRef = useRef(null)
      const panelRef = useRef(null)
      // One measuring stand-in per tier, created once for the entry's lifetime.
      const probeRefs = useMemo(() => ({
        full: { current: null },
        wide: { current: null },
        medium: { current: null },
        small: { current: null },
      }), [])

      const selectDisk = useCallback((label) => {
        setPreferredDisk(label)
        writePreferredDisk(label)
      }, [])

      // The composer dock is one flex row shared with the session statistics,
      // the context meter, and whatever else a panel adds; a subagent panel is
      // far narrower than the main window. Measure the room this entry really
      // gets and drop readings instead of letting the segments be crushed.
      useLayoutEffect(() => {
        const node = rootRef.current
        if (!node) return
        const dock = readingRow(node)
        if (dock === null) return
        const dockWidth = dock.getBoundingClientRect().width
        if (!(dockWidth > 0)) return
        let used = 0
        let neighbours = 0
        for (const item of layoutItems(dock)) {
          if (item === node) continue
          used += item.getBoundingClientRect().width
          neighbours += 1
        }
        // The dock is `gap: 12px`, so one gap sits between each pair of items.
        const available = dockWidth - used - neighbours * 12
        const widthOf = (key) => {
          const probe = probeRefs[key].current
          return probe === null ? Number.POSITIVE_INFINITY : probe.getBoundingClientRect().width
        }
        const next = available >= widthOf('full') ? 'full'
          : available >= widthOf('wide') ? 'wide'
            : available >= widthOf('medium') ? 'medium'
              : available >= widthOf('small') ? 'small' : 'hidden'
        setTier((previous) => (previous === next ? previous : next))
      })

      // Losing the whole entry must also drop its panel: the anchor is gone.
      useEffect(() => {
        if (tier === 'hidden' && open) {
          setOpen(false)
          setAnchor(null)
        }
      }, [tier, open])

      useEffect(() => {
        let alive = true
        const controller = new AbortController()
        const load = async () => {
          try {
            const response = await fetch(ROUTE, { signal: controller.signal, cache: 'no-store' })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const body = await response.json()
            if (!alive) return
            setStats(body)
            setError(null)
          } catch (cause) {
            if (!alive || cause?.name === 'AbortError') return
            setError(String(cause?.message ?? cause))
          }
        }
        const tick = () => {
          if (typeof document !== 'undefined' && document.hidden === true) return
          void load()
        }
        void load()
        const timer = setInterval(tick, POLL_MS)
        document.addEventListener('visibilitychange', tick)
        return () => {
          alive = false
          clearInterval(timer)
          document.removeEventListener('visibilitychange', tick)
          controller.abort()
        }
      }, [])

      const close = useCallback(() => {
        setOpen(false)
        setAnchor(null)
      }, [])

      const toggle = useCallback(() => {
        if (open) {
          setOpen(false)
          return
        }
        const rect = rootRef.current?.getBoundingClientRect()
        if (rect !== undefined && rect !== null) {
          setAnchor({ top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right })
        }
        setOpen(true)
      }, [open])

      useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (!(target instanceof Node)) return
          if (rootRef.current?.contains(target) === true) return
          if (panelRef.current?.contains(target) === true) return
          close()
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') close()
        }
        const onResize = () => close()
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown)
        window.addEventListener('resize', onResize)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown)
          window.removeEventListener('resize', onResize)
        }
      }, [open, close])

      const panelStyle = useMemo(() => {
        if (anchor === null || typeof window === 'undefined') return null
        const width = Math.min(380, window.innerWidth - 24)
        const left = Math.min(Math.max(12, anchor.left), Math.max(12, window.innerWidth - width - 12))
        return {
          left: `${left}px`,
          bottom: `${Math.max(12, window.innerHeight - anchor.top + 8)}px`,
        }
      }, [anchor])

      if (stats === null && error === null) return null

      const offline = stats === null
      const built = offline ? { segments: [], selectedDiskLabel: '' } : buildSegments(tier, stats, t, preferredDisk)
      // Hidden probes report how much room each tier needs without occupying
      // any: they are absolutely positioned and invisible, so a tier decision
      // never depends on the layout it is producing.
      const probes = offline ? null : TIERS.map((key) => {
        const candidate = key === tier ? built : buildSegments(key, stats, t, preferredDisk)
        return h('span', {
          key,
          ref: probeRefs[key],
          className: 'dsm-pill dsm-probe',
          'data-tier': key,
          'aria-hidden': true,
        },
          h('span', { className: 'dsm-glyph' }, h(Glyph)),
          candidate.segments)
      })

      const title = offline ? error : t('pill.hint')
      const showRow = offline || tier !== 'hidden'

      return h('div', { className: 'dsm-root', ref: rootRef, 'data-tier': offline ? 'offline' : tier },
        probes,
        showRow
          ? h('button', {
            type: 'button',
            className: 'dsm-pill',
            'data-system-monitor': '',
            'aria-label': offline ? `${t('pill.aria')}: ${t('state.offline')}` : t('pill.aria'),
            'aria-expanded': open,
            disabled: offline,
            title: title ?? undefined,
            onClick: toggle,
          },
            h('span', { className: 'dsm-glyph' }, h(Glyph)),
            offline
              ? h('span', { className: 'dsm-value' }, t('state.offline'))
              : built.segments)
          : null,
        open && stats !== null && panelStyle !== null
          ? createPortal(h('div', {
            className: 'dsm-panel',
            ref: panelRef,
            role: 'dialog',
            'aria-label': t('detail.aria'),
            style: panelStyle,
            onPointerDown: (event) => event.stopPropagation(),
          }, h(DetailPanel, { stats, selectedDisk: built.selectedDiskLabel, onSelectDisk: selectDisk, t })), document.body)
          : null)
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          const tag = ensureStyles()
          return () => {
            tag?.remove()
          }
        }, 'system-monitor: styles')
        ctx.effect(() => ctx.locale.register(NS, { en, ru }), 'system-monitor: dictionaries')
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'system-monitor',
          order: 2,
          locale: NS,
        }, SystemMonitor))
      },
    }
  },
})
