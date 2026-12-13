# Spatial body pairs and phase-local geometry

PERF-06 / TASK-100.1 and PERF-07 / TASK-100.2, 2026-10-12.
Comparison engine: `59e6d8f`. These are behavior-preserving optimizations;
C2 impulse, crush, repair, clocks and correction limits are unchanged.

## Executive Summary

Spatial indexing removes the global body-pair scan; phase-local geometry sharing
reduces repeated transformations without changing collision decisions. Original
crash outputs match exactly, and headless/build/Chromium validation passes.
Measured CPU work falls substantially, but adverse samples and whole-frame stalls
remain. Further world synchronization and correction-pass work stay separate.

## PERF-33 shared collision geometry

As of 2026-12-13, the commit guard still captures fresh paths after the last response and world
clamp. For a stable path at time zero or one, it compares the actual sampled
position and quaternion to the stored transform with `Object.is`. It also
checks source geometry, including mutable vertices, planes, edge order and
shape metadata. A match reuses transformed vertices and individual polygon
boxes, completing missing planes on demand. A miss runs the usual transform.
The guard keeps depths, recovery admission, masks, timing groups and final
fractions private. Custom paths without a stability guarantee stay independent.

Each prefix uses its original path and the exact product of sample time and
prefix limit. A clipped endpoint can therefore reuse an interior sample. In
the 100-interval regression, clipping at one half reused all 51 poses of the
shorter sweep. Rotation allowances visit each participating hull once per
pair. An unresolved initial depth selects the detailed escape walk before
subdivision begins. Existing subdivision, revalidation and fallback limits
remain in force.

Continuous translation SAT preserves raw edge magnitudes because the squared
cross-product cutoff of `1e-12` depends on them. Exact duplicates and opposites
collapse to one direction. Two axis-aligned boxes now generate nine crosses
instead of 144. Floating-point variants can survive rotation. The first-order
window uses unit edge directions and exact normalized axis comparisons.
Both paths use scalar projections. After 2,048 stored first-order axes, the
guard tests further axes directly. This bounds scratch space without dropping
witnesses. The raw-edge oracle checks 48 seeded cases across seven scales.

The correction owner retains candidate adjacency by broadphase index across
ticks. Each discovery still checks the entire roster for identity, mobility
and geometry versions. A changed roster rebuilds adjacency. On a stable roster,
the index can accept just the changed slots if its revision matches. Another
caller invalidates this shortcut. Static and moving trees refit independently
and rebuild on membership or quality changes. Median selection gives
O(K log K) construction. Ordered pairs and exceptional bounds keep their
existing semantics. Pair rows and world results still expire each tick.

### Controlled measurements

Compared with `4cc5a3d`, the 12 plane cases from `tools/crash-report.mjs` and
the three vehicle pairs extended to five ticks produced byte-identical JSON
for motion, contacts, deformation, damage and parts. The table shows summed
inclusive time in `collectBodyContacts` and `BodyTrajectoryGuard.run` from
single cold Node runs. These short timings vary with host load.

| Pair                  | Guard hull transforms | Contact collection (ms) |  Guard (ms) |
| --------------------- | --------------------: | ----------------------: | ----------: |
| Eagle3 head-on        |                10 → 0 |             4.06 → 3.49 | 1.74 → 2.04 |
| Buggy and Bigdump     |                10 → 0 |             2.21 → 1.25 | 1.21 → 0.73 |
| Eagle3 offset by 0.14 |               88 → 68 |             2.00 → 1.64 | 4.43 → 3.85 |

Each pair ran 11 discovery calls and five commit checks. Only the offset
case needed intervals, with 20 first-order and 19 sampled both times.
No pair needed revalidation or a first-order fallback in these three cases.
Use `bodyPairDiagnostics` to inspect `correctionEndpointHits` and
`prefixSampleHits` separately from new guard transforms.

### Production checks

The [TIMBER replay](replay-benchmark.md) used Chromium 156 with ANGLE Vulkan
SwiftShader at 720 × 450, seven cars and 580 pedestrians. The 1.25 s window
began at 3.4 s with a 0.25 s lead-in. Both builds matched every state signature
from frames 119–162, including six warm-up frames. Each measured window had
59 retry rounds and seven crash attributions. The original recording had 161
and 12 respectively. Replay reconstructs the race from a partial state.

| Time in ms, median / p95 / max |           Baseline |              Final |
| ------------------------------ | -----------------: | -----------------: |
| Callback interval              | 48.8 / 81.1 / 86.0 | 45.3 / 71.0 / 80.2 |
| Frame CPU                      | 30.5 / 60.7 / 84.3 | 28.3 / 60.3 / 68.9 |
| Response                       |  4.5 / 29.2 / 29.7 |  3.7 / 24.5 / 36.6 |
| Guard including world checks   |    1.8 / 7.6 / 8.8 |   1.8 / 6.0 / 10.3 |

The guard median stayed flat and its worst sample increased. The transform
counts demonstrate less duplicate work. A single short software-rendered
comparison cannot establish a hardware FPS gain or eliminate rare stalls.

The production Chromium crash matrix exercised Stock Eagle3, Buggy, Bigdump
and Advanced 69Mach1. It also checked reverse escape, Eagle3 bumper joints,
a controlled Porker2 split and repair. Console, failed-request and WebGL
error counts were zero. To playtest, drive into a rival at an angle, reverse
past the detached parts and repair. Check that the car can back away and
that loose parts still collide after release.

## Original implementation (PERF-06 and PERF-07)

`BodyBroadphase` indexes resting and moving AABBs in balanced trees. The resting
tree survives calls, checking every body's identity, index and six bound
components before reuse. Wake-up, removal, reorder and in-place bound changes
invalidate it. Moving bounds are rebuilt per phase. Returned pairs retain the
original `i < j` order; filters and narrow-phase contact emission retain their
relative order. Nonfinite and inverted bounds use an exact conservative fallback.
No resting/resting scan is needed. Body roster validation remains linear;
construction uses median sorting, O(K log² K). Dense intersecting populations
can still have quadratic output.

Both contact recollection and the independent commit/projection guard use this
index. Attachment-root unions are separately enumerated inside ancestry groups,
merged in original order and filtered before union. Static props never join
otherwise unrelated vehicle trajectories.

Each `BodyTrajectoryGuard.run` owns a new working set keyed by body, path and
fraction. Certified stable paths share transformed vertices, planes and bounds
across pairs. Explicit constant-pose certificates collapse their geometry samples
to one. Depths, initial overlap and escape allowances remain pair-specific.
No geometry survives correction, crush, split, repair or projection phases.
Only the spatial index survives; disposal releases it.

Simulation callsites certify captured, pure integration/projection paths.
Uncertified custom paths retain conservative rotation-arc bounds and private
samples; immovability alone cannot certify a constant path. Constant immovable
convex props use tighter actual transformed bounds. If **any analytic sphere**
participates, all bodies retain the previous conservative envelope: native
Float32/tolerance contacts can extend beyond tight model bounds.

## Measured work and timings

Short serial Chrome DevTools MCP captures used original Stock Timber/Eagle assets,
six normal rivals, 466 noncars and 584 pedestrians. Hardware backend: AMD Radeon
Graphics, ANGLE/radeonsi OpenGL 4.6; viewport 1414×987, DPR 1.484375, drawing buffer
2098×1465, four-sample MSAA. The installation was served read-only.

A separate unchanged source checkout supplied the baseline collector and guard.
Frozen working-set comparisons use identical live hulls, masks and cached native
40 ms paths, and assert exact ordered contact data and every guard fraction.
Serialization is included in the timings. Every ABBA sample is retained below.

| Frozen workload / path                               | Baseline ABBA samples (ms) | Optimized ABBA samples (ms) |
| ---------------------------------------------------- | -------------------------- | --------------------------- |
| Start, 473 bodies / collector                        | 1.5, 1.2                   | 0.6, 0.4                    |
| Start / guard                                        | 6.1, 6.2                   | 1.4, 0.8                    |
| Damaged, two jointed bumpers, 475 bodies / collector | 15.1, 6.4                  | 1.3, 0.5                    |
| Same / guard                                         | 13.4, 10.7                 | 2.6, 3.2                    |
| Prepared seven-part workload, 480 bodies / collector | 4.6, 4.2                   | 1.1, 1.0                    |
| Same / guard, first capture                          | 11.7, 11.9                 | 4.9, **30.7**               |
| Same / collector, second capture                     | 2.7, 3.1                   | 0.8, 0.4                    |
| Same / guard, second capture                         | 12.8, 15.8                 | 4.6, 3.6                    |

The 30.7 ms optimized sample is retained, not discarded. These short shared-host
samples establish work reduction, not steady-state FPS or a universal speedup.
The prepared seven-part workload explicitly queues seven authored Eagle bodywork
records through the native detach constructor, then places their physical bodies
near a lightly crushed Eagle at the Timber fence. It is **not** a reproduction of
a natural seven-part crash or the user's exact canyon route.

For its actual 480-body collector arguments, 114,960 old pair opportunities become
38 leaf bounds tests plus 292 tree-node tests, selecting four pairs and emitting
five identical contact rows. The guard performs 64 leaf tests plus 302 node tests,
selecting 32 pairs. It transforms 1,879 hulls versus 2,027 baseline transforms,
with 818 shared-snapshot hits. Transform instrumentation counts source face-array
maps outside timed samples and restores their property descriptors afterward.

The deterministic sparse480 test reduces actual filter calls from 114,961 to two
(including the narrow guard's repeated predicate), with three bounds tests and
16 node tests. A shared-12-partner test reduces source-point clone calls from
13,856 to 4,224, with 1,216 shared-snapshot hits. Clone counts also include source
feature work; they are not mislabeled as hull transform counts.

A bounded 16-native-tick ABBA run on the evolving prepared state had four-tick
mean CPU times **77.88 / 30.05 / 27.78 / 54.78 ms** (baseline/optimized/optimized/
baseline). Collector calls were 9/8/8/8, each with the actual 480-body argument;
collector totals were 73.9/5.3/2.8/34.3 ms. No state reset occurs between batches,
and AI does not advance between direct diagnostic ticks. This supports lower
pair cost, but is not an identical-state whole-tick benchmark.

Normal keyboard driving was also inspected in the hardware browser. The later
prepared-state app capture, with draw submission suppressed but normal AI/HUD/
scene work retained, ran 18 ticks averaging 32.74 ms (max 64.6 ms), and 122 contact
collections averaging 0.47 ms. It displayed 36.16 FPS with frame max 105.2 ms.
A normal rendered start drive displayed 26.39 FPS. Earlier mixed-method half-second
captures on a different, heavily damaged two-part state include clock catch-up:
first two batches ran no ticks; later batches averaged 227/266 ms. They remain
in the raw evidence and are not paired throughput measurements. Stalls remain.

## Validation and limits

- Exact full numerical output equality for 15 original Eagle3, Buggy and Bigdump
  crash scenarios: motion, angular response, deformation, component damage and
  detached parts.
- Ordered-pair oracle covers randomized rosters, exceptional bounds, touching,
  activation, mutations, reorder and duplicate identities.
- Guard oracle covers shared/disconnected groups, arbitrary masks, multihull
  overlap escape, tunneling, full turns, custom paths, original cars, hull/COM/
  pose changes, repair and the Float32 sphere tolerance regression.
- Full headless suite: **2,600 passed**, no failures/skips. Production build passes. Production Chromium crash matrix
  passes Stock Eagle/Buggy/Bigdump and Advanced Mach1 driving/impacts, reverse
  escape, Eagle bumper joints/repair and Porker split/repair, with no application
  errors, failed requests or WebGL errors. Hardware MCP driving, damaged-body
  captures and screenshots also pass; baseline diagnostic imports alone produce
  Three.js's multiple-instance warning.

Tight static geometry preparation still transforms all certified static hulls
once per phase. Reuse across correction passes belongs to PERF-12; world
synchronization, invalidation and local face discovery belong to PERF-08–11.
This work does not claim the entire Timber performance problem is solved.

Opt-in `simulation.bodyPairDiagnostics` reports actual call population, index
rebuilds, tree/leaf work, masks, joints, rows and guard snapshots. It is unset in
normal gameplay. `/tools/body-pair-performance-probe.mjs` provides the bounded
comparison when served by a local source server with a separate baseline source
server. It is not imported by the app or bundled into production.

Raw reports are ignored under `artifacts/perf-06-07-*.json`; original assets and
asset-derived fixtures are never committed.

## PERF-28 sphere bodies and sleeping limbs

A stationary polygonal target keeps its tight transformed bounds when a sphere
is present. Sphere envelopes carry the combined 0.01-unit allowance from the
two narrow-phase probe boxes. The guard reuses body radii within a phase and
retains them across phases only for immutable hulls with the same local COM.

Settled severed limbs retain their PHIL registration and collision geometry.
The simulation skips free forces and quiet-state integration until a contact
or external velocity wakes the body. The final pose is published once per
tick. The pair-guard regression checks a near-tolerance sphere contact and a
remote sphere beside static geometry. The bone simulation regression settles
a limb, counts force and world queries, then strikes it with an active noncar.
