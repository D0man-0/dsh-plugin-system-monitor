# Changelog

All notable changes to this plugin are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.3.2] - 2026-12-19

### Fixed

- **Orphaned sampler after a Host restart.** When DeepSeek Harness died
  without disposing the plugin (app update, crash, force kill), Windows kept
  the PowerShell sampler alive and it kept sampling forever; repeated restarts
  piled up old samplers (observed: two processes, ~240 MB, the stale one
  burning CPU continuously). The Host now passes its pid
  (`DSH_SYSMON_PARENT_PID`); the script checks it every tick and exits once
  that process is gone, and also exits when the output pipe closes. The Host
  additionally kills the child from its own `exit` hook.
- The sampler's restart counter now resets after a successful sample, so one
  crash no longer uses up the three restarts for the lifetime of the process.

## [1.3.1] - 2026-12-03

### Fixed

- The row measured its own wrapper instead of the shared dock row, so in a
  subagent panel it still believed it had room and got squeezed until the
  labels collided (`CPGPURAMET`). It now steps out of the renderer's
  `display: contents` anchors, measures the real flex row, and compares that
  room against the natural width of each tier, kept in invisible probes.
- Segments no longer shrink into each other: a reading is dropped, or the tail
  is clipped, but labels never overlap.

## [1.3.0] - 2026-12-03

### Added

- The reading row adapts to the room it actually gets: it measures the dock
  minus its neighbours and drops readings (bars first, then disk and network,
  then GPU) instead of wrapping onto a second line, and hides itself when
  almost nothing is left. Narrow subagent panels no longer push the row into
  the composer toolbar.

## [1.2.0] - 2026-11-29

### Changed

- `intervalMs` now reaches the sampler loop instead of being accepted and
  ignored; `intervalMs: 2000` halves the background CPU cost.
- `gpu: false` and `net: false` now skip those counter queries in the sampler
  rather than only hiding the fields, so they really lower the process cost.
- The Host sampler stops 60 seconds after the last reading instead of two
  minutes.
- GPU dedicated memory is refreshed every 8 seconds instead of on every GPU
  tick, and volume usage is cached for 5 seconds on the Host.

### Fixed

- The README promised configurable sampling that did not exist; the documented
  values now have the described effect.

## [1.1.0] - 2026-11-29

### Changed

- The composer row reports disk **read and write throughput** instead of volume
  fullness. Fullness stays in the detail panel for every volume.
- Clicking a volume in the detail panel selects the volume the row reports; the
  choice is kept in `localStorage` and falls back to the boot volume when that
  volume disappears.

### Fixed

- GPU load now reflects the busiest GPU engine instead of the `3D` engine only,
  so compute, copy, and video work no longer read as idle.
- GPU readings refresh about twice as fast: the sampler keeps a one-second
  cadence and alternates GPU and disk counter queries across ticks.
- GPU counter queries read only the fields they use, which cut their cost.

### Added

- Per-engine GPU breakdown (3D, high priority 3D, compute, copy, video decode)
  in the detail panel.
- Smoke tests for the Host route, the sampler snapshot, and the browser module.

## [1.0.0] - 2026-11-29

### Added

- Compact CPU, GPU, memory, network, and disk row in the composer dock, with a
  click-open detail panel (per-core CPU, per-volume disks, per-interface
  network, GPU memory and temperature).
- Host sampler served at `GET /api/system-monitor` on the Connection exact
  Fetch registry, started on the first reading and stopped after two idle
  minutes.
- Windows sampler (one long-lived PowerShell process) for network throughput,
  GPU load, and disk rates; Linux support through `/proc/net/dev` and
  `nvidia-smi`.
- English and Russian interface copy, plugin icon, and a single-image detail
  page.
