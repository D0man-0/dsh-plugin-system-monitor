English | [Русский](README.ru.md)

<p align="center">
  <img src="icon.svg" width="88" alt="System monitor icon">
</p>

<h1 align="center">System monitor</h1>

<p align="center">
  <strong>Live CPU, GPU, memory, network, and disk load of the machine running DeepSeek Harness — right in the composer dock.</strong>
</p>

<p align="center">
  <img alt="DeepSeek Harness 0.2.2-rc.5" src="https://img.shields.io/badge/DeepSeek%20Harness-0.2.2--rc.5-4d6bfe">
  <img alt="Node.js 20+" src="https://img.shields.io/badge/Node.js-%E2%89%A520-3c873a">
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-2ea44f">
</p>

![The reading row under the DeepSeek Harness composer](docs/preview.png)

## Features

A compact row in the composer dock, next to the session statistics, showing live readings below the input card. Click it to open the detail panel.

| Reading | What it reports |
|---|---|
| **CPU** | Load of the last second from per-core tick counters; the panel adds per-core bars and the machine uptime. |
| **GPU** | The busiest GPU engine — the counters Task Manager reads. NVIDIA through `nvidia-smi` (utilization, dedicated memory, temperature); other cards through the Windows GPU Engine counters with a per-engine breakdown (3D, compute, copy, video decode). |
| **RAM** | Physical memory in use. |
| **NET** | Aggregate throughput per second, broken down per interface and direction in the panel. |
| **DISK** | Read and write throughput of the volume you pick; the panel keeps every volume's used space, and clicking a volume puts it on the row. |

- One-click detail panel: per-core CPU, per-volume disk usage, per-interface network, GPU engine breakdown, VRAM and temperature. `Esc`, an outside click, or a window resize closes it.
- Polls once a second, pauses while the page is hidden, and stops the Host sampler 60 seconds after the last request.
- No dependencies and no build step: one Host module, one browser module, one PowerShell script.

Readings above 70% turn amber and above 90% red.

### Narrow panels

Subagent panels and small windows leave far less room than the main composer. The row measures the space left after its neighbours and renders the widest tier that fits, so readings drop instead of wrapping or colliding:

| Room left | Row shows |
|---|---|
| ≈ 530 px | all five readings, with bars |
| ≈ 445 px | all five readings, bars off |
| ≈ 295 px | CPU, GPU, RAM, network |
| ≈ 165 px | CPU, RAM |
| less | the entry hides itself |

The detail panel stays available at every tier that shows the row.

## Installation

**Requirements:** DeepSeek Harness `0.2.2-rc.5` (Desktop or `dsh web`) and Node.js 20+.

**From the UI**

1. Open **Plugins → Add plugin** and pick this directory.
2. Enable **System monitor**.
3. Restart DeepSeek Harness once so the Host half loads.

**From the CLI**

```sh
dsh plugin --profile <profile> add <path-to-this-directory>
```

Then restart DeepSeek Harness.

## Usage

1. Open any session — the readings appear below the composer card.
2. Click the row to open the detail panel.
3. In the panel, click a volume to put its read/write rates on the row. The choice is remembered in this browser.

> [!NOTE]
> The row needs room: in a narrow subagent panel it can reduce to CPU and RAM, or hide itself completely.

> [!TIP]
> GPU counters are the most expensive part. Set `intervalMs: 2000` or `gpu: false` in the plugin config to cut the background cost — see [Performance](#performance).

## Configuration

All fields are optional. They go into the plugin row in `cordis.patch.yml`:

```yaml
- id: system-monitor
  name: '@local/dsh-system-monitor'
  config:
    intervalMs: 1000     # sampler tick in ms, 500–10000; 2000 halves the CPU cost
    gpu: true            # false skips the GPU counter queries entirely
    net: true            # false skips the interface counters entirely
    volumes: ['C:\\']    # explicit mount points instead of auto-detection
```

`intervalMs`, `gpu`, and `net` change what the sampler collects, not only what it reports: turning GPU or network off removes those counter queries and lowers the process cost. `volumes` replaces auto-detection (every local volume, boot volume first).

## Performance

Measured on a Ryzen 7 3800X (16 threads), Windows PowerShell 5.1, with a session open:

| Sampling | CPU | Memory | GPU / disk refresh |
|---|---|---|---|
| `intervalMs: 1000`, GPU on (default) | ~8% of one core (0.5% of the machine) | ~110 MB | 2 s |
| `intervalMs: 2000` | ~4% of one core | ~100 MB | 4 s |
| `gpu: false`, `intervalMs: 1000` | ~6% of one core | ~90 MB | disk 2 s, no GPU |
| nothing polls (hidden tab, another panel) | 0% — the process exits after 60 s | — | — |

One reading request costs about 0.5 ms on the Host and returns ~1.3 KB. The cost scales with the number of GPU engine instances on the machine (each process touching the card adds one), so a busy desktop costs more than a freshly booted one.

## How it works

| File | Role |
|---|---|
| [`index.js`](index.js) | Host plugin: builds the sampler and serves `GET /api/system-monitor` on the Connection exact Fetch registry. |
| [`metrics.js`](metrics.js) | Machine readings: CPU deltas, memory, volume usage, and the platform watcher feeding network, GPU, and disk rates. |
| [`sampler.ps1`](sampler.ps1) | Windows watcher: one long-lived PowerShell process, one JSON line per tick. |
| [`client.js`](client.js) | Browser half: the `conversation.composer.dock` entry, polling and the detail panel. |

The route lives on the Connection Fetch registry, so only an authenticated page of this Host can read it; readings never leave the machine.

On Windows, all sampled readings come from one PowerShell process per Host. The Host passes its pid in `DSH_SYSMON_PARENT_PID`; the script checks it every tick and exits when the Host is gone or the output pipe closes, so a crash, force quit, or update cannot leave an orphan sampler behind. On Linux, network comes from `/proc/net/dev` and GPU from `nvidia-smi`.

## Development

```sh
npm test
```

The suite runs without a Harness or a DOM:

- [`tests/host.mjs`](tests/host.mjs) mounts the Host half on a stub Context and checks the JSON the route returns.
- [`tests/client.mjs`](tests/client.mjs) loads `client.js` through a stub module loader, runs `apply()`, and walks the rendered tree at five dock widths to check the adaptive ladder.
- [`tests/metrics.mjs`](tests/metrics.mjs) builds a real sampler, waits one interval, and validates the snapshot shape, the disabled-reading flags and the sampler environment.

`client.js` reloads in the browser live; changes to `index.js`, `metrics.js`, or `sampler.ps1` need a DeepSeek Harness restart.

<details>
<summary>Publishing to npm</summary>

The manifest keeps the local name `@local/dsh-system-monitor` and `"private": true` so a checkout links into a profile without a registry. To publish, rename the package and the `name` in [`cordis.patch.yml`](cordis.patch.yml), drop `"private": true`, add `repository`, `homepage`, and `bugs`, then `npm publish` and `dsh plugin --profile <profile> add <package>`.

</details>

## Limitations

- Readings describe the machine of the **Host** process; a browser on another computer still shows the Host machine.
- GPU support is best-effort: `nvidia-smi` is exact; the Windows counter fallback reports the busiest engine and approximates Task Manager; other systems report "unavailable" instead of guessing.
- Disk read/write rates come from the Windows logical-disk counters; on Linux the panel shows used space only.
- If PowerShell is unavailable on Windows, CPU, memory, and disk space keep working and network, GPU, and disk rates report "unavailable".
