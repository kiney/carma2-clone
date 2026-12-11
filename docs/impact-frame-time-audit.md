# Impact frame-time audit · 2026-12-11

## Executive Summary

The reported symptom is occasional 1–5 FPS around collisions, destruction
and explosions. Three short production crashes exposed a reproducible **first-hit
rendering hitch**. A separate historical hardware capture shows **expensive physics
ticks repeated five times per frame**. The historical attachment bug is fixed.
The current runs did not reproduce a sustained 1–5 FPS episode or isolate an
explosion as the trigger.

All three [selected tickets](../backlog/README.md) are now complete.
[PERF-38](#perf-38-validation) prepares effect programs at load time.
[PERF-36](c2-timebase-re.md#browser-catch-up-budget-perf-36) limits catch-up
between ticks. [PERF-39](bug-captures.md#impact-validation-2026-12-11) isolated
a 146.5 ms physics tick after an explosion. Individual ticks remain unbounded.

## Pre-change production evidence

Built revision `78ee672` with Vite into an isolated directory and served it
through the production asset server. Three serial headless Chromium runs used
ANGLE Vulkan SwiftShader at **720 × 450**. Each drove for about 3.1–3.3 seconds
using the Stock Eagle3 head-on case from
[the crash matrix](../tests/browser-crash-matrix.mjs). The fixture limits active
cars to Eagle3 and a similar-mass rival (wideboy here), places the rival five
units ahead and gives the player a forward roll of two units/s followed by W.
All three recorded crash attribution and a player deformation revision change.
No page, console, request or WebGL errors were observed.

Times below are milliseconds. RAF is the interval between consecutive animation
timestamps. Frame wall time spans callback entry through the recorder's frame
end. Simulation includes frame-final work inside `updateFrame`. Render is the
sum of the two renderer calls. Method times are inclusive. Log queries fall
inside render and may include driver waits. No GPU elapsed-time claim follows.

| Run | Frames | RAF p50 / p95 / max   | Frame wall p50 / p95 / max | First damaging frame | Simulation | Render | Shader and program log queries |
| --- | -----: | --------------------- | -------------------------- | -------------------: | ---------: | -----: | -----------------------------: |
| A   |     37 | 66.6 / 183.4 / 1016.6 | 24.4 / 138.9 / 174.1       |                174.1 |       22.0 |  135.5 |                     unmeasured |
| B   |     46 | 66.6 / 166.6 / 183.4  | 29.4 / 176.5 / 179.8       |                179.8 |       27.2 |  129.8 |                          107.1 |
| C   |     48 | 66.6 / 149.9 / 166.7  | 24.4 / 129.8 / 169.4       |                140.9 |       21.3 |  104.8 |                           86.1 |

The samples include cold frames. Nearest-rank percentiles use one fewer
interval than callbacks. The temporary observer extended the timing approach
in [performance-probe.mjs](../tools/performance-probe.mjs) with per-callback
counters. To repeat, bracket the recorder's begin/end frame, time simulation
steps and both draw passes, and record the first change in deformation revision.
Preserve the correction observer identity for contact collectors. B and C waited
for pedestrians as well as rivals before driving. Count `linkProgram`,
`getProgramInfoLog`, `getShaderInfoLog`, `bufferData` and draw calls. In C,
match newly linked program identities against visible materials via the
renderer properties after the draw. The inspection itself adds overhead.
These are small, instrumented software-renderer samples with differing
populations and fragment counts. They establish the path and its timing on this
backend. Hardware savings require a separate test.

- **First use.** B and C each linked two programs on impact. C matched
  [spark lines](../src/sparks.ts) using vertex colours and
  [car shrapnel](../src/shrapnel-materials.ts) using untextured Phong materials.
  An earlier pedestrian hit linked an untextured basic mesh for
  [native fragments](../src/ped-blood.ts). Its log queries took 141.0 ms in C.
  In B, rendering fell from 129.8 to 10.6 ms on the following frame with 200
  fragments still visible. Prepare the real variants with the race lighting
  and retain their compiled state. Check load cost and keep shader diagnostics.
- **Fragment burst.** B went from 3 to 200 active shared fragments. Geometry
  count rose from 284 to 488, and drawArrays calls from 96 to 298. There were
  610 bufferData calls across the impact frame, taking about 1 ms in the calls
  themselves. This leaves driver and later draw cost open. C had 406 bufferData
  calls. [ShardRuntime](../src/smash-shards.ts) allocates per admitted glass
  triangle and subdivides before checking the first slot. Its shared pool
  differs from the 30 car shrapnel meshes. Qualify PERF-40 after shader warm-up.
- **Loading.** A started as soon as rivals were ready. Before any car impact,
  two observed callback starts were 1039.8 ms apart. A 1016.6 ms RAF interval
  appeared one row later. The exact blocking operation is unknown. Population
  loading [continues after race start](../src/main.ts). B measured an early
  97.9 ms pedestrian update against a 3.2 ms median. Keep startup and steady
  crowds separate when testing PERF-32.
- **Explosions.** The [smash dispatcher](../src/main.ts) can emit audio,
  activations, follow-ups, debris and awards alongside explosions.
  [ExplosionRuntime](../src/explosion.ts) caps sprites at 50. PERF-30 already
  prepares smoke and explosion shaders. Compare a confirmed explosion, a
  damage-only control and a repeated effect. Capture sound starts and delayed
  decodes too. [One-shot audio](../src/audio.ts) shares decoded data but creates
  a source and gain per request. AUD-03 tracks this unmeasured risk. No evidence
  here supports reducing particle counts or silencing effects.

## Historical hardware evidence

Re-read the local Junkyard capture from 2026-12-07 00:35 UTC, before PHY-25.
Chromium 156 used AMD Radeon Graphics (radeonsi gfx1150), **2749 × 1883**.
Across 3,717 frame records, recorded frame wall time was 13.7 ms median,
31.7 ms p95, 41.6 ms p99 and **4761.0 ms maximum**. The tail illustrates why
even p99 can miss the failure. Group completed step records with the following
frame of the same generation in stream order. Difference the cumulative skipped
counter. A frame's RAF interval describes the time leading into it.

| Physics tick(s) | Steps | Step total (ms) | Frame wall (ms) | New skipped time (ms) | HUD FPS |
| --------------- | ----: | --------------: | --------------: | --------------------: | ------: |
| 1836            |     1 |           796.7 |           811.9 |                     0 |      53 |
| 1837–1841       |     5 |          4744.7 |          4761.0 |                   760 |      53 |
| 1842–1846       |     5 |          4403.1 |          4422.4 |                  4560 |       1 |

A rematerialized opponent's jointed wing was left behind. The resulting sweep
woke scenery and drove extreme motion. PHY-25 / TASK-153 corrected hierarchy
relocation and admission in `355b143` and `78ee672`. The table ends with the
capture. It cannot establish recovery time or a recurrence on the current build.

The [absolute physics window](../src/physics/frame-window.ts) still plans up to
five fixed 40 ms steps. [VehicleSimulation.updateFrame](../src/physics/simulation.ts)
executes them consecutively before presentation. In B, five steps in the next
frame cost only 17.6 ms including finalization. Keep cheap catch-up. A browser
budget can stop between expensive ticks but cannot rescue a single blocked tick.
Test actual completed time, resynchronization, interpolation and once-only
damage and awards. See [timebase](c2-timebase-re.md) and
[historical feedback](perf13-root-cause-analysis.md).

## Selecting the next fix

Capture first event, worst frame, consecutive intervals over 200 ms, time to
recovery and skipped simulation time. Report missing recovery when a trace ends.
Use a matched ordinary drive, a cold event and a repeat on the same backend.
Protect actual contacts, severing, damage, repair, AI, controls and timers.
Use [local diagnostics](bug-captures.md) and keep captures and decoded data out
of Git. A long RAF gap with little measured callback work also requires checking
[focus and browser scheduling](live-browser-cadence.md).

| Observed signature                               | Owner and check                                                                                                                                                                                                                        |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New programs on the first visible hit            | PERF-38 / TASK-154. Check actual variants and first vs repeated draw time.                                                                                                                                                             |
| Several expensive ticks per frame                | PERF-36 / TASK-151. Bound catch-up and measure any simulation time lost.                                                                                                                                                               |
| Unattributed episode or ambiguous trigger        | PERF-39 / TASK-155. Correlate frame, step, effect and scheduling evidence.                                                                                                                                                             |
| Expensive single tick with extreme motion        | Check recent teleports, joint gaps and contact energy first. Revisit PERF-24 / TASK-129 on concrete recurrence.                                                                                                                        |
| Repeated pair sweeps and trajectory revalidation | PERF-33 / TASK-148. Count intervals, fallbacks and changed poses.                                                                                                                                                                      |
| Small local response with broad maintenance      | PERF-41 / TASK-157 reduced [response maintenance](local-response-performance.md). The TIMBER grid replay still shows extreme pedestrian bone motion during world contact checks. See PED-18 / TASK-164.                                |
| Ordinary world collection dominates              | PERF-35 / TASK-150. Separate cache misses and face traversal from extreme sweeps.                                                                                                                                                      |
| Large contact matrices dominate                  | PERF-34 / TASK-149. Measure [active-set transitions](../src/physics/normal-solver.ts) before changing numerical factorization.                                                                                                         |
| Repeated crush or texture changes                | PERF-42 / TASK-158 and PERF-43 / TASK-159. [Shape crush](../src/damage.ts) repeats [impact setup](../src/physics/crush.ts) per vertex. WAM tier swaps clone textures and dirty materials. Neither mechanism alone establishes a stall. |

## PERF-38 validation

Three defers program diagnostics, uniforms and attributes to first use. Three
renderer-lifetime sample materials now hold the untextured variants across race
changes. Loading compiles with the real scene lights and requests the uniforms
while diagnostics are enabled. The empty sample geometry never enters the
scene. No effect or gameplay RNG is used. The pinned Three implementation's
`currentProgram` property is an integration point to recheck on upgrades.

Two serial 3.1 s Chromium runs used the same Stock head-on setup at 720 × 450
on AMD Radeon Graphics (radeonsi gfx1150, ANGLE OpenGL 4.6). Chrome DevTools MCP
was unavailable. Playwright instrumented the real renderer and GL calls.

| Metric (ms unless noted)                                                   |                     Before |                   Prepared |
| -------------------------------------------------------------------------- | -------------------------: | -------------------------: |
| Initial navigation to ready / selected reload through population readiness |                5970 / 3937 |                5280 / 4571 |
| Frame wall p50 / p95 / p99 / max                                           | 16.5 / 37.6 / 78.7 / 145.6 | 13.5 / 31.2 / 56.2 / 135.0 |
| First fragment / first damaging vehicle hit / next attributed hit          |         27.5 / 78.7 / 20.3 |         19.8 / 40.3 / 20.1 |
| First vehicle hit render / log queries                                     |                43.7 / 23.2 |                   13.9 / 0 |
| Program count before effects / after both                                  |                    11 / 14 |                    14 / 14 |

No links or shader/program log calls occurred on the three prepared first uses.
Both drives executed 79 physics ticks with zero skipped time. Load and frame
totals vary with background work and event timing. One pair of runs cannot
isolate the load cost or predict sustained performance. The four-car Stock and
Advanced SwiftShader crash matrix also passed across reloads, including visible
effect program checks, damage, repair and a severe crash. No GL, console or
request errors occurred. The three persistent sample materials are shared
across loads. There is no per-race sample allocation.
