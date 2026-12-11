# Trapped parts and collision response (PED-18)

## First unstable contact

The [TIMBER grid window](replay-benchmark.md) reproduced the roughly half-second
frame on build `4a74350`. The fresh race has seven cars and 580 pedestrians.
Its input schedule comes from the user's recording. The extra explosion and
stall occur in the reconstruction. The original frame took 39.9 ms.

Temporary browser probes recorded velocity changes at force preparation,
world and pair collection, contact callbacks and finalization. They retained
both OLD solver points, directions, proposed impulses and joint rows. Replaying
the resulting groups through `resolveContacts` with deferred friction reproduced
the proposed normal impulses before any damage callback. All captured rows
and original geometry stay outside the source tree.

At frame 129 the affected body was pedestrian 45833's already detached left
leg, bone 3, a box of mass 0.007. It entered response at speed 2.86 and spin
12.49 rad/s. It came between the road, Jetcar and Tbucket. No joint rows were
present. The first two groups dissipated energy, even though spin reached
366 rad/s. The next group contained 14 contacts. A road point was already
separating at 12.73 units/s while the opposing vehicle contact closed at
12.82 units/s. The original branch demanded a further positive velocity change
on both. The numerical solver satisfied those equations, feeding impulses 4.149
and 4.623 into the squeeze. Jetcar's kinetic energy rose from 12.11 to 41.32
in simulation units.

Later in the same tick a floor and two edge rows drove spin from 901 to
17,836 rad/s. The following solve loaded an opening road row at 796.9 units/s
and the closing car contact at 764.5 units/s with impulses 192.9 and 196.8.
The leg reached 140,298 rad/s and Jetcar accelerated from 5.56 to 154.9 units/s.
The resulting damage, extra explosion, broad face queries and repeated
trajectory integration were downstream effects.

An intermediate build correcting just the impact branch exposed a second
mechanism in the severe Nice Beaver test. At tick 36 a detached part of mass
0.003 had two opening road points (4.55 and 0.138 units/s) and effectively
zero approach at wideboy's surface. The rest branch used curved endpoint
drift to demand impulses of 0.582 and 0.657. Spin jumped from 807 to 6,810
rad/s and reached 894,652 rad/s during retries. In that instrumented run,
one frame took 914 ms. End-of-tick spin alone missed the event.

## Browser adaptation

The impact pass still starts with the original clipped closing speed and bias.
For a multi-contact impact containing an opening row, check
the work before invoking callbacks. With signed normal speed `v` (positive
when opening), impulse `p` and effective inverse mass matrix `K`, contact work
is the sum of `p[i] * (v[i] + (Kp)[i] / 2)`. The solver already reports
`Kp` as demand plus residual. Allow the usual half-bias term per impulse
and the opening work of each independently biased row. An isolated opening
row would receive `bias / K[i][i]`. This keeps ordinary corner bias intact.

If coupled work exceeds that allowance, solve the same rows again with
contact demand `-v`. A partial numerical failure leaving an incoming impact
unresolved also qualifies when the group has an opening row. This is an
inelastic projection onto nonnegative post-impact normal speeds. The closing
side can still activate an initially opening support. All contacts remain
available, including separate lever arms. Joint targets are preserved. For
negative unilateral demands even tiny negative multipliers leave the active
set because clamping one on a light body can invalidate the velocity solution.
Damage, friction and the retry owner receive only the final response.

The impact fallback applies across body types. In the rest branch only
pedestrian bone contacts use signed normal speed directly. The reproduced
Nice Beaver packet then adds zero energy. After the accepted normal and joint
impulses are summed, detached limbs with a positive accepted impulse also
use the existing friction spin rule before another prediction. It reduces
rotation above roughly 1.57 radians per tick to 0.785 radians. Previously
this rule ran only after the expensive trajectory checks, subject to friction
queue capacity and eligibility. Linear transfer, friction timing, final
trajectory protection and the native retry budget remain in place. These
are intentional changes to the original response and angular limit timing.

## Regression checks

The seven procedural regressions in `tests/contact-squeeze.test.mjs` failed
on the prior engine. They cover both row orders, a moving or stationary
neighbor, genuine load transfer, rotation and independent solver points.
The stationary neighbor originally received 6.046 impulse units. It now
receives zero. A neighbor advancing at one unit/s still receives the two
impulse units needed to stop its mass of two. Additional contact tests cover
ordinary opening bias, a light first row with a small negative trial multiplier,
curved rest drift, spin before a retry and disabled callback rows.

## Production checks on 2026-12-12

Serial headful Chromium 156 runs used AMD Radeon gfx1150 via ANGLE OpenGL 4.6.
Grid and late windows used 3223 × 1727. The severe crash control used 720 × 450.
The table gives measured callback intervals and frame wall times in ms. The
grid baseline is the final PERF-41 build. Both final grid runs used
`index-CymPAIg2.js`.

| Window        | Median FPS | Callback p50 / p95 / max | Peak frame | Frame 129 | Response in 129 |
| ------------- | ---------: | -----------------------: | ---------: | --------: | --------------: |
| Grid baseline |       18.9 |     52.8 / 177.7 / 531.4 |      529.1 |     529.1 |           411.6 |
| Grid A        |       35.8 |       27.9 / 58.7 / 86.4 |       83.5 |      28.2 |             6.4 |
| Grid B        |       38.8 |       25.8 / 50.1 / 62.3 |       60.0 |      46.6 |             7.1 |
| Late drive    |       33.9 |       29.5 / 52.2 / 53.3 |       50.5 |         — |               — |

Both grid runs matched all 44 signatures including warm-up. Relative to the
old build the first intentional divergence is at frame 126. A resting pair
closing at 0.004745 units/s received 0.000003924 impulse instead of 0.000008270.
The 38 measured frames still completed 32 steps with one deferred step.
The false explosion disappeared, so the subsequent workload changed. Frame
129 ended with 29 bodies instead of 73. The window had 120 fragments instead
of 177, seven crash attributions instead of ten and 59 retries instead of 195.
The late drive matched all 82 baseline signatures. Short desktop samples do
not establish a general median FPS improvement.

Separate instrumented grid comparisons on frame 129 measured 27 → 3 retries,
180 → 26 uncached world guard evaluations and 6,231 → 168 world hull transforms.
Native world contact calls fell from 170 to 17, and trajectory calls including
commitment from 243 to 46. Peak bone spin observed in world checks across the
window dropped from 140,298 to 38.7 rad/s. Directly re-solving the old
14-contact group also changed the energy delta from +29.34 to −0.1113
before the spin rule. This checks the failing input independently of drift.

The [severe Eagle3 versus wideboy setup](bug-captures.md#impact-validation-2026-12-11)
retained actual W input, destruction, smoke, fire and explosions. Over 3.1 s
the two final runs produced 43 and 39 explosion sprites, three detached parts
each and 466 and 586 fragments. Frame wall p50 / p95 / max was
34.6 / 95.8 / 130.4 and 31.6 / 82.6 / 119.5 ms. Both peaks were during
startup. Peak response was 68.0 and 63.0 ms. No browser errors, failed
requests or WebGL errors were observed. These live scenarios vary with
timing and are independent controls. Repeated low-impulse floor and vehicle
contacts still consumed 635 and 1,055 retries over 74 and 76 ticks. PERF-45
tracks this remaining cost.
