# System monitor

Live load of the machine running DeepSeek Harness: processor, graphics card,
memory, network, and disks. It sits in the composer dock as one compact row of
readings and opens a detail panel when clicked.

![Readings in the composer dock](docs/preview.svg)

## What it shows

| Reading | Source |
|---|---|
| **CPU** | Per-core tick counters from `node:os`, diffed between samples, so the value is the load of the last second. The panel lists every core and the machine uptime. |
| **GPU** | The busiest GPU engine, the same counters Task Manager reads: NVIDIA through `nvidia-smi` (utilization, dedicated memory, temperature), otherwise the Windows `GPU Engine` counters with a per-engine breakdown (3D, high priority 3D, compute, copy, video decode). |
| **RAM** | Physical memory in use, from `node:os`. |
| **NET** | Adapter throughput per second, sampled from the .NET interface counters on Windows and `/proc/net/dev` on Linux. The panel breaks it down per interface and by direction. |
| **DISK** | Read and write throughput of the volume you pick. Click any volume in the panel to put it on the composer row; the choice is remembered. The panel also keeps each volume's used space, so fullness stays one click away. |

Values above 70% turn amber, above 90% red, in both the row and the panel.

### Narrow panels

The composer dock is shared with the session statistics and the context meter,
and a subagent panel is much narrower than the main window. The row measures
the room it actually gets — the dock row minus the other entries and their gaps
— and renders the widest tier that fits, so readings are dropped instead of
being squeezed or wrapped onto a second line:

| Room left for the row | What it shows |
|---|---|
| ~580 px | all five readings with their bars |
| ~480 px | all five readings, bars off |
| ~330 px | CPU, GPU, RAM, and network |
| ~175 px | CPU and RAM |
| less | the entry hides itself |

The detail panel is unaffected: every reading stays available one click away
while the row is shown.

## Install

Requires DeepSeek Harness `0.2.2-rc.5` (Desktop or `dsh web`) and Node.js 20+.

**From a local checkout:**

1. Open **Plugins → Add plugin** and pick this directory.
2. Enable **System monitor**, then restart DeepSeek Harness once so the Host
   half loads.

**From a package manager:**

```sh
dsh plugin --profile desktop add <path-to-this-directory>
```

## Using it

1. Enable the bundle and open any session: the readings appear below the
   composer card, next to the session statistics.
2. Click the row for the detail panel; `Escape`, a click outside, or a window
   resize closes it.
3. Click a volume inside the panel to choose the one the row reports.

Polling runs once a second, pauses while the page is hidden, and the Host
sampler stops 60 seconds after the last request.

## Configuration

The plugin row accepts these optional values in `cordis.patch.yml`:

```yaml
- id: system-monitor
  name: '@local/dsh-system-monitor'
  config:
    intervalMs: 1000     # sampler tick, 500–10000; 2000 halves the CPU cost
    gpu: true            # false skips the GPU counters entirely
    net: true            # false skips the interface counters entirely
    volumes: ['C:\\']    # explicit mount points instead of auto-detection
```

`intervalMs`, `gpu`, and `net` change what the sampler collects, not only what
the answer shows: turning GPU or network off removes those counter queries and
lowers the process cost.

## Performance

Measured on a Ryzen 7 3800X (16 threads) with a session open:

| Sampling | CPU | Memory | GPU and disk refresh |
|---|---|---|---|
| `intervalMs: 1000`, GPU on (default) | ~8% of one core, 0.5% of the machine | ~110 MB | 2 s |
| `intervalMs: 2000` | ~4% of one core | ~100 MB | 4 s |
| `gpu: false`, `intervalMs: 1000` | ~6% of one core | ~90 MB | disk 2 s, no GPU |
| nothing polls (hidden tab, another panel) | 0% — the process is gone after 60 s | — | — |

One reading request costs about 0.5 ms on the Host and returns ~1.3 KB.

## How it works

| File | Role |
|---|---|
| [`index.js`](index.js) | Host plugin: builds the sampler and serves `GET /api/system-monitor` on the Connection exact Fetch registry. |
| [`metrics.js`](metrics.js) | Machine readings: CPU deltas, memory, volume usage, and the platform watcher that feeds network, GPU, and disk rates. |
| [`sampler.ps1`](sampler.ps1) | Windows watcher: one long-lived PowerShell process emitting one JSON line per tick. |
| [`client.js`](client.js) | Browser half: the `conversation.composer.dock` entry, polling and the detail panel. |

The route is registered on the Connection Fetch registry, so only an
authenticated page of this Host can read it; the readings never leave the
machine.

The Windows sampler is tied to the Host that started it: the Host passes its
pid in `DSH_SYSMON_PARENT_PID`, the script exits within one tick after that
process is gone, and a closed output pipe also ends it. A Host crash, force
quit, or update therefore cannot leave an orphan PowerShell process sampling
in the background.

## Development

```sh
npm test
```

The suite runs three checks without a Harness or a DOM:

- `tests/host.mjs` mounts the Host half on a stub Context and validates the JSON
  the route returns.
- `tests/client.mjs` feeds `client.js` through a stub module loader, runs
  `apply()`, and renders the dock entry once to catch a broken contract or a
  render path that throws.
- `tests/metrics.mjs` builds a real sampler, waits one interval, and checks the
  snapshot shape on the current machine.

Editing `client.js` reloads the browser half live; changing `index.js`,
`metrics.js`, or `sampler.ps1` needs a DeepSeek Harness restart.

## Limits

- Readings describe the **Host** process machine. A browser opened on another
  computer still sees the machine that runs DeepSeek Harness.
- GPU support is best-effort: NVIDIA through `nvidia-smi` is exact, the Windows
  counter fallback reports the busiest engine and is a good approximation of
  Task Manager's figure, and other vendors or systems report "unavailable"
  rather than guessing.
- Disk read/write rates come from the Windows logical-disk counters; on Linux
  the panel shows used space only.
- The sampler runs in one background PowerShell process on Windows; if
  PowerShell is unavailable, CPU, memory, and disk space keep working and
  network, GPU, and disk rates report "unavailable".
- GPU counters are the most expensive reading: the cost grows with the number
  of GPU engine instances on the machine (each process that touches the card
  adds one), so a busy desktop costs more than a freshly booted one.

## Publishing to npm

The manifest keeps the local name `@local/dsh-system-monitor` and
`"private": true` so a checkout can be linked into a profile without a
registry. To publish:

1. Rename the package to an available, unscoped name, and update the `name` in
   [`cordis.patch.yml`](cordis.patch.yml) to match.
2. Drop `"private": true` and add `repository`, `homepage`, and `bugs` fields.
3. `npm publish`, then `dsh plugin --profile <name> add <package>`.

## License

MIT — see [LICENSE](LICENSE). Changes are listed in [CHANGELOG.md](CHANGELOG.md).
