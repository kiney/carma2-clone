# Rolling playtest bug captures

The recorder starts automatically, including with debug mode off. **Save bug
capture** in the upper-right corner downloads a local `carma-bug-….c2bug` file.
It works in normally opened Chromium/Firefox sessions without MCP, an upload,
or a directory permission request. The button title shows retained seconds and
recording memory. A capture can also be read through `window.carma.bugCapture`.

Retention is up to **180 seconds of unpaused play**. Pauses and race loading
preserve history; an immediate pause notification protects history even if a
locked workstation stops animation callbacks. Race changes retain the rolling
history with separate generation IDs. The data is in RAM: reloading/closing the
page loses it. A completely blocked browser main thread must become responsive
before it can process a save click.

## Budget and runtime policy

The recorder budget is **512 MiB**, allocated on demand. It reserves 16 MiB for
bounded construction/scratch and half the remainder for one immutable download;
the rolling storage itself has a **248 MiB accounted limit**. Bookkeeping and
fixed slots are charged as well as exact-sized payload backing buffers. Oldest
records are evicted on time/byte pressure; an additional bounded record count
protects against extremely dense tiny events. Memory pressure can shorten the
retained time below three minutes. Drop/eviction/omission counters are exported.

This is an accounting budget for recorder-owned data, not a promise that the
whole browser process or garbage collector stays below512MiB. The game and GPU
assets have their own memory. The controls retain at most one download URL,
revoke it before the next export, and release it after60seconds. External callers
that retain multiple snapshots/Blobs own that extra memory.

Hot paths copy Float64 records into a circular store. They do not hash meshes,
wrap collision/query providers, force GPU synchronization or change random
streams. Before/after physics states, computed normal-contact candidates,
accepted normal responses and joint candidates are separate phases. Deferred
friction is finalized later. Geometry/context keyframes are bounded and sampled
every five active seconds; their omissions are explicit. Observer errors stay
inside the recorder, with bounded error messages; repeated faults stop recording
rather than breaking the game.

## Recorded evidence and limitations

- Active rigid bodies: stable weak IDs, pose/candidate pose, velocities,
  mass/inertia/COM, player/AI controls, component damage, structural revisions,
  attachment/sleep/recovery flags and shared native RNG state.
- Contacts: body/source actor IDs, source face, finite face triangle, both solver
  points, normals, impulse/closing speed, callback acceptance, final normal-solver
  acceptance and post-normal response velocities. Rejected callbacks remain
  distinguishable; their proposed impulses are not claimed as applied.
- Keyframes: bounded collision hulls and joint geometry, owners and names.
- Frames/events: game/real timing, CPU time, camera, visible geometry counts,
  skipped physics time, race/car/track/difficulty, race state, key transitions,
  pause/resume, load generations and uncaught browser error summaries.
- Export metadata: production bundle URL through context, user agent, GPU
  renderer, drawing-buffer dimensions, pixel ratio, schema and recorder counters.

This is **diagnostic reconstruction**, not a deterministic whole-game replay.
Render-mesh deformation, all AI/pedestrian state machines, pending world queues,
custom random streams, asynchronous work and every outer-frame mutation are not
fully serialized. Unsupported analytic bone shapes and geometry truncation are
marked. It is useful for deriving numerical collision fixtures and attributing
damage/costs without promising restoration of an arbitrary complete race.

Captures can contain original-game-derived collision geometry. Keep them local
or in ignored `artifacts/`; `*.c2bug` is ignored. Never commit captures or decoded
original-derived JSON, and never write them into `carma2_orig/`.

## Comparing a capture with a later build

The [replay benchmark](replay-benchmark.md) runs a selected driving window in
an isolated production browser. It checks repeatability across builds and
reports deviations from the original recording separately. PERF-44 adds
`gameAdvanced` at the end of the frame schema to mark gameplay updates even
when no physics tick was due or two consecutive game timestamps were equal.

Use the recorded frame distribution as a baseline for that drive. Match the
track, vehicle, graphics backend, drawing buffer and debugger settings. For a
specific incident, use the nearby vehicle poses, camera positions, body count
and contact or effect counts to check how closely a fresh scene matches.
Compare two builds with the same setup, warm-up and measurement window.
Report callback wall time and actual delivery intervals separately.

The TIMBER! pedestrian check used the recorded stop plus orientation read
from the still-open debugger. A fresh race at that location reproduced two
failed preparations on the same population identities. It did not recover
the five stuck actors, their prior trajectories or the full damage history.
Use such samples to test a particular mechanism. Replaying key transitions
alone cannot reproduce several minutes of traffic, AI, contacts or browser
scheduling. Actual frame times have to be measured again on each build.

## Reading a downloaded file

```sh
node --import tsx tools/read-bug-capture.mjs ~/Downloads/carma-bug-example.c2bug
node --import tsx tools/read-bug-capture.mjs ~/Downloads/carma-bug-example.c2bug --stalls
node --import tsx tools/read-bug-capture.mjs ~/Downloads/carma-bug-example.c2bug --json /tmp/bug.json
```

The first command prints metadata/counts/time ranges. The optional output streams
decoded records to a **new** file under `/tmp` or repository `artifacts/`; it
refuses existing files, source paths and the original installation. Nonfinite
Float64 values become explicit `NaN`/`Infinity`/`-Infinity` strings in JSON. The
binary file preserves their actual numeric values.

Container `C2BUGCAP` version1 has a20-byte little-endian header:8-byte magic,
uint32 version, uint32 metadata-byte length and uint32 record count. UTF-8 JSON
metadata follows. Each record has a16-byte header (Float64 active milliseconds,
uint32 kind, uint32 payload length), followed by payload. Numeric payloads are
Float64 on the supported little-endian browser targets. Metadata supplies header
and row schemas. Kinds1/2/3/7 are body/frame/contact/joint numbers;4/5/6 are UTF-8
JSON context/events/collision keyframes. Flags bits0–8 mean immovable,
rotation-locked, attached, sleeping, wasted, world-recovery, world-overlap,
body-recovery and body-overlap. Body kinds1–6 mean car, noncar, car part,
pedestrian, pedestrian bone and other.

`npm run test:bug-capture` builds and tests a real browser download. Unit tests
cover age/byte/count eviction, aliasing, format bounds, pause-without-RAF,
nonfinite data, joint/contact phases, scalar ownership, fault isolation and
exact procedural physics parity with recording installed.

## Finding impact stalls

Save after a hitch, ideally after a few more frames of driving. The `--stalls`
report prints one JSON object. It groups consecutive frames at or above 100 ms
of callback wall time or unexplained incoming delay. It retains the first
episode and the worst remaining ones, up to 20 in chronological order.
Inspect `preceding`, `first`, `peak`, `last` and `following`. Recovery is
the first continuous frame below threshold. A pause, race change, missing
frame or capture end can leave recovery unknown.

- RAF timestamps and actual callback entry times are separate clocks. For
  each incoming interval the report subtracts the preceding callback's wall
  time before testing the residual. RAF timestamps alone give only an estimate
  of delivery delay. Neither interval is added to the callback duration.
- Match ticks by record order, generation and active timestamp. Count only
  phase-1 accepted normal responses. Omitted rows can lower the observed count.
  Compare `completedSteps` and `deferredSteps` with `skippedPhysicsDeltaMs`.
  Only a later resync confirms lost time. Old files lack some columns.
  Missing and inconsistent measurements appear as `null`.
- `responseMs` includes the local response loop, retries and in-step damage.
  `retryRounds` counts retry rounds. `guardMs` covers the subsequent prediction
  and final world and pair checks. Both times are inside `stepCpuMs`.
  `remainingStepMs` excludes them.
- Outside steps, `populationMs` covers rivals and pedestrian update and finish,
  `damageMs` covers final ordinary crush and crash processing, `smashMs`
  covers the final smash flush including respawns, and `renderMs` covers CPU
  submission of both scene passes including matrix preparation. There is no
  GPU synchronization. `unknownFrameMs` subtracts steps and these four spans
  once each. Other effects, audio, HUD and scheduling can contribute to it.
- Counters measure crash attributions, admitted split or detached bodies,
  explosion sprites and shared shard-pool creations. A single explosion may
  emit many sprites. Pool creations include glass and pedestrian fragments.
  Attribution can be absent even when damage or effects occur.

The v1 frame prefix is unchanged. Fifteen appended Float64 values cost 120
bytes per active frame, about 1.24 MiB over 180 seconds at 60 Hz within the
same ring limit. One scratch object is reused across frames.

## Impact validation (2026-12-11)

Serial Playwright Chromium production runs used AMD Radeon Graphics, radeonsi
gfx1150, ANGLE OpenGL 4.6 at 720 × 450. The Stock Nice Beaver setup placed
wideboy five units ahead of Eagle3 and limited active cars to this pair.
Controls used no input. Drives started at 2 or 45 model units/s with W.
Each run included startup after race selection and population readiness.
The same external timing probes were installed in all five runs. Times in ms.

| Setup                  | Frames |  RAF p50 / p95 / max | Callback wall p50 / p95 / max | Recorder CPU total |
| ---------------------- | -----: | -------------------: | ----------------------------: | -----------------: |
| Control, off, 3.1 s    |    173 |  16.7 / 33.2 / 116.7 |           11.1 / 28.9 / 116.6 |                  0 |
| Control, on, 3.1 s     |    165 |  16.7 / 33.4 / 133.3 |           12.6 / 30.2 / 138.4 |                8.6 |
| Ordinary impact, 3.1 s |    157 |  16.7 / 33.4 / 116.6 |           12.5 / 34.2 / 117.2 |               10.7 |
| Severe impact, 1.8 s   |     53 | 16.7 / 100.0 / 166.7 |          22.5 / 119.9 / 174.2 |                8.7 |
| Severe repeat, 3.1 s   |     65 | 33.4 / 100.1 / 250.1 |          33.7 / 107.6 / 242.5 |               20.9 |

Recorder CPU measures guarded observer calls. It excludes the external probes
and some timer and counter overhead. Both controls completed 79 ticks with
zero skips. Short evolving runs cannot isolate the cost of the new fields.
The control's 138.4 ms startup frame spent 108.1 ms in population work.
The first ordinary attributed hit took 46.1 ms and created 172 fragments.

The severe run admitted 36 explosion sprites in frame 3 (45.9 ms) and a
detached body in frame 38. Frames 51–53 took 133.0, 174.2 and 119.9 ms.
At the peak, one tick took 146.5 ms including 105.3 ms of response with
25 retry rounds and 39.0 ms of guards. Rendering took 11.0 ms. Two steps
were deferred, then four more in the final frame, with 40 ms of confirmed
skipped time. The recording ends there. This identifies expensive phases
without establishing which contact, algorithm or effect triggered the work.

The longer repeat admitted 33 explosion sprites and three parts. Frames
43–45 took 129.2, 242.5 and 107.6 ms. Tick 38 again dominated the peak.
Its 216.5 ms included 169.2 ms of response (32 retry rounds, 104 accepted
contact rows, 25 bodies) and 43.3 ms of guards. Rendering took 8.7 ms.
Frame 46 fell below threshold at 80.6 ms, 483.3 ms after the episode began.
That is still slow. The run completed 69 ticks and skipped 400 ms in total.
Both severe runs justify profiling the response loop before changing fragment
rendering. They do not isolate the cost of roster refresh within that loop.

The older local Junkyard capture contains 3,717 frames. Tick 1836 took
796.7 ms in an 811.9 ms frame, then two five-step frames took 4,761.0 and
4,422.4 ms. The report marks the end as truncated. This capture predates
PHY-25. Legacy callback intervals and phase counters remain unknown.

## Validation (2026-10-29)

The full isolated suite recorded3,470 tests:3,465 pass,5 skip,0 failures.
Focused ring/runtime/CLI checks also pass after integration. The production build
passes. Actual Chromium input, pause/resume, race replacement, a real downloaded
file and decoded same-generation body coordinates are checked by the browser
harness. An initial browser-test mismatch compared a pre-reload position with
an unrelated post-reload record; the test now explicitly selects the matching
generation and committed phase, retaining the exact-coordinate assertion.

A short serial hardware MCP run used ANGLE AMD Radeon (radeonsi gfx1150 /
LLVM19.1.7), OpenGL4.6, drawing buffer2073×1438, DPR about1.48, 4×MSAA. After a
one-second warm-up, recording-off/on windows lasted1.8seconds each:

| Metric                      | Recording off | Recording on |
| --------------------------- | ------------- | ------------ |
| Physics ticks               | 46            | 45           |
| Tick CPU median / p95       | 6.05 /19.1ms  | 6.30 /12.0ms |
| Frame interval median / p95 | 16.7 /33.4ms  | 16.7 /33.4ms |
| Recorder callback CPU total | 0ms           | 12.3ms       |

The12.3ms includes body/contact and frame records, about0.27ms per observed tick.
A subsequent one-second run crosses the five-second geometry/context interval:
9ms total recording work, zero recording errors. These are different evolving
scene states on a shared workstation, not a controlled statistical FPS claim.
They show no major regression in this sample. No console warnings/errors or
WebGL errors were observed; gameplay/menu screenshots were visually inspected.
The decoded browser download and hardware reports/screenshots remain ignored in
`artifacts/bug-capture/`.
