# Sustained slowdown on TIMBER! (2026-12-12)

Two Stock Eagle Green captures on production `ad49f40` show an accumulating
physics workload. The debugger was attached in Chromium on AMD Radeon
gfx1150 via ANGLE OpenGL. The live scene measured 3792 × 2032 at the CPU
probe, with seven cars and 580 pedestrians. Both captures had zero recorder
errors and zero omitted contacts or bodies. The byte limit shortened history.

| Unpaused play | First capture | Second capture |
| --- | ---: | ---: |
| Retained seconds | 55.36 | 56.27 |
| Complete physics steps | 1,347 | 1,000 |
| Median HUD FPS | 28 | 12 |
| FPS range in final five seconds | 10–12 | 9–11 |
| Callback interval p50 / p95 / max (ms) | 35.1 / 84.2 / 199.8 | 80.25 / 114.7 / 217.1 |
| Median CPU / local response / render (ms per frame) | 32.8 / 16.1 / 5.1 | 77.0 / 44.1 / 8.9 |
| Median retries per frame | 41 | 107 |
| Median bodies in last 100 steps | 58 | 82 |

During the second window the cumulative skipped physics clock increased by
15.96 seconds. The final five seconds had a median 101.5 ms of frame work,
including 58.1 ms in local response. A subsequent short CPU profile attributed
2,057 of 3,155 samples to local response. Repeated shape validation during
pair collection and input refresh was expensive. Changes in body count and
traffic prevent inferring a fixed FPS gain from these measurements.

## PERF-46 · Shared friction capacity

The fixed 50-entry pool in `src/physics/contact.ts` spans all response groups
and retries of a physics step. Normal impulses still apply after saturation.
Only queued contacts surviving the final ownership check can produce friction
and publish the corresponding collision flags and solver-local velocities.
An earlier body can consume the pool before spatially unrelated objects get
a turn. These objects can keep sliding and add contacts on the next step.

Reconstruct demand in callback order from complete steps, using accepted
phase-0 packets, positive normal impulses and source types other than 9 and
11. Count both participants when checking which bodies reached the first
50 slots. These are queue admissions before the final flush.

- Median demand rose from 88 to 137 rows. All 1,000 steps of the second
  capture overflowed, with 63 to 200 excess rows per step. The coupe and its
  doors generated a median 66 rows and took a median 40 slots.
- In each of those steps 12–17 scenery bodies had eligible contacts.
  **Zero** reached the first 50. The median demand in the final 100 steps
  was 198.5 rows. The earlier capture had no such scenery contacts.
- After the independent wreck experiment below, the paused terminal scene
  still had a median 82 excess rows over 15 direct physics steps. Ten
  index-14 props stayed awake throughout. Temporarily retaining overflow in
  order for 50 steps reduced that group to 9, 7, 4 and 0 moving props over
  the first four steps. All ten stayed at rest after restoring the cap for
  nine more steps. Total movable scenery fell from 17 at baseline (median)
  to four. These sequential steps isolate the mechanism. They omit the
  normal frame loop and cannot establish a production frame rate.

## PERF-47 · Alternating terrain responses

The coupe (4) and its hinged doors (612 and 613) retained identical positions
and orientations in both windows. In every step from 15187 through 16186,
the first coupe row alternated between an upward vertex support on face 109
and a downward edge contact on face 94 of the same actor. The support and
edge normals had dot product about −0.994. Each of the 15 cycles took two
attempts. This exhausted the local budget every step. The conflict spans
successive predictions, beyond the single-collection PED-14 filter.

In the live debugger, excluding only that downward edge response on this
car while keeping final trajectory guards reduced the number of world
collections for the three bodies from 90 per step to six, six and then
zero. The car rose by about 0.000276 model units and slept. This is a
diagnostic intervention. A general correction must distinguish real edge
hits and overhead constraints. The captures start after the wreck became
stuck, so the initiating crash is unknown.

## Local evidence

Ignored files under `artifacts/bug-captures/` include
`2026-12-12-005432-12fps.c2bug`, `2026-12-12-0059-slideshow.c2bug` and
`timber-0059/` with the CPU profile, measurements and local analysis scripts.
From that subdirectory, run
`python3 exact.py ../2026-12-12-005432-12fps ../2026-12-12-0059-slideshow`
to check admissions and frame statistics. The live experiments advanced
the original scene after export. They did not restore a game from capture
or change production code.

## PERF-46 correction and controlled reconstruction

Production keeps a single ordered deferred queue. Each participating rigid
state can admit its first 50 records per step. A pair counts against both
states and stays eligible while either has room. World support (including
type 14) counts only against A. Aliases share a budget. Storage is bounded
by 50 times the participating state count. This deliberately changes the
original global cap while preserving unsaturated order, impulse copies,
lever and orientation timing, and removal checks. Quiet processing reads
the actual flush flags. Standalone passes use the same admission policy.
The separate native flag oracle retains its original 50-row behavior.

A portable 32-box floor regression produced 64 positive impulses. Previously
the last seven boxes received no friction in step one. All now get friction,
settle within six steps and respond to a subsequent hit. Isolated controls
cover reversed traversal, zero surface friction, aliases and a late pair.

The production Chromium reconstruction used Stock TIMBER, ANGLE Radeon
gfx1150 OpenGL 4.6 at 1400 × 900. The player slot hosted the coupe with
captured hulls and hinged doors. Both doors retained the recorded world
recovery bits. Ten index-14 props started from their later recorded poses
and velocities. Rival updates and further crush on the wreck were disabled
to isolate the recorded load. The normal game loop, pedestrian population,
rendering and capture ran. This combines two moments in a short controlled
test and includes startup work. It does not replay the whole drive.

| Build | Active props at end | Median dropped friction rows / step | Median retries / step | Callback p50 / p95 / max (ms) |
| --- | ---: | ---: | ---: | ---: |
| Baseline, 41 steps | 10 | 73 | 54 | 105.6 / 155.8 / 323.2 |
| PERF-46, 42 steps | 0 | 0 | 37 | 94.3 / 163.1 / 230.4 |
| PERF-46 and PERF-47, 41 steps | 0 | 0 | 8 | 35.2 / 85.0 / 236.8 |

With PERF-46 alone, all ten props received contact flags on step one and
slept by step 13. The wreck still exhausted its attempts. Timing varied
and p95 increased in this first comparison. A separate W-driven severe
Eagle3 / wideboy crash
on Nice Beaver produced three detached parts, 40 explosion sprite events
and deformation on both cars. Full repair cleared both component arrays.
The browser probes recorded no WebGL, console or request errors.

## PERF-47 correction and controls

The browser now carries accepted support into the immediately following
world-only retry for the same seed. A positive vertex impulse can suppress
a nearly opposite edge impulse on the same body and hull when the contact
point is moving away from the support and into the edge. The speed at the
point must be at most 0.012. The point must lie within one quiet step
(0.00048 model units) of the finite shared edge. The neighboring triangle
must slope away on the same static actor, with a bend of at most 30°.
These are experimental browser limits. The existing 5° simultaneous seam
test and the final swept motion guard are unchanged. Rejection, failed
solves, roster or world changes and recollection discard prior support.

The local three-body test loads the captured state at tick 15200 and the
original TIMBER geometry. Attempts fell from 30 on every tick to
**2, 2, 0, 0, 0, 0, 0, 0**. Both doors stayed hinged and the damaged hulls
were unchanged. This test skips when the local inputs are missing. A
portable tilted box still hits the edge during its sweep and the final
guard limits the motion. Other controls retain overhead contacts, sharp
ledges, slots, moving surfaces, fast impacts and reversed travel.

In the combined browser run the wreck slept on step two. No step exhausted
its retries. Median local response time per frame fell from 62.6 to 8.3 ms
against baseline. The maximum interval remained high during startup. After
measurement, dropping a prop onto the coupe woke it with a positive impulse
and both hinges intact. The separate Nice Beaver crash still deformed both
cars, detached three parts and generated 39 explosion sprite events. Full
repair cleared component damage. Both probes were free of WebGL, console
and request errors. Run `python3 tab.py original friction both` in the
ignored `timber-0059/comparison/` directory to inspect the distributions.
