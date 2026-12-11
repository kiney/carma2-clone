# Replay performance benchmark (PERF-44)

Compare the same driving workload in two production builds. Use a single
short window at a time on the shared workstation. Both builds need the
PERF-44 driver. A saved report can serve as the baseline after rebuilding.

## Running a comparison

Start the local production server with `npm run build && npm start`. In a
second terminal, set `capture` to a saved [bug capture](bug-captures.md).
The following commands use the local TIMBER! test if present.

```sh
capture=artifacts/bug-capture/timber-peds-2026-12-11/paused.c2bug

# Validate the complete recording offline.
npm run benchmark:replay -- "$capture" --inspect --start 0 --seconds 180

# Select 1.25 seconds of driving after a 250 ms lead-in.
npm run benchmark:replay -- "$capture" --headful --width 1896 --height 1016 --ratio 2 \
  --start 3.4 --seconds 1.25 --warmup 0.25 --name before

# After rebuilding, use the same capture, window and graphics configuration.
npm run benchmark:replay -- "$capture" --headful --width 1896 --height 1016 --ratio 2 \
  --start 3.4 --seconds 1.25 --warmup 0.25 --compare before --name after
```

Omit the time arguments for the final two seconds with up to 500 ms of
preceding gameplay. Times are relative to the first retained callback in
active recording time. A measured window must lie within one continuous race
segment. Use `--url` for another local port and `--help` for other settings.
The default browser is headless. Check the actual GPU and drawing buffer
in each report. Use `--software` for functional checks. Leave the isolated
window visible and untouched until it closes.

Reports live under ignored `artifacts/replay/`. Names omit the extension.
Omitting a name creates a timestamped file. The tool refuses overwrites.
Exit 2 reports the first diverging source frame and suppresses timing deltas.
Exit 1 indicates an error such as incompatible settings or missing evidence.

## What repeats

- The isolated page selects the captured track, car and difficulty. It sets
  the race-load random state when available and waits for both populations.
  A rolling capture can lose the load event and some car identities.
- At the cut, the harness restores player and matching active rival positions,
  rotations, velocities and angular velocities using the engine's pose
  restoration path. Repeated models match in roster order. The report lists
  restored models and counts unmatched rivals. The camera starts at a recorded
  position looking at the player. Three paused renders prepare the renderer.
- The driver applies held controls and key edges in record order. Each real
  animation callback consumes one recorded sample. Simulation time, frame
  period and completed step count come from the capture, including deferred
  catch-up work. Replay uses race-relative time for crash history and stunt
  awards. New captures mark gameplay advances explicitly. Older captures
  with step counts use changes in clock, period, steps and population cost
  to distinguish render-only frames. Normal play retains its live time budget.
- The regular recorder runs throughout. After measurement the tool checks
  the downloaded replay capture against the selected controls and timing.
  SHA-256 signatures include post-step bodies excluding measured CPU time,
  contact and joint records, camera position, random state and effect counts.
  The comparison checks the source, schedule, runtime environment and these
  signatures including warm-up. It allows a different application bundle.
- The report separates historical and measured distributions. Median FPS
  uses the reciprocal of the median callback start interval. Mean FPS uses
  elapsed callback time. The first interval crosses the measurement boundary
  and is excluded. Frame wall time includes CPU submission and possible
  waits. GPU execution time is unavailable. The timeline links slow callbacks
  to original frame numbers and phase costs.

A fresh race lacks prior crush, detached parts, exact pedestrian poses, AI
queues, powerups, full camera history and asynchronous loading order. Positions
evolve freely after initialization. Check the original position error in world
units, body counts, retries, effect totals and original frame durations before
drawing conclusions about a playtest. Long runs can drift, reach a terminal
race state or overflow recorder retention on a slower machine. Use smaller
windows if that happens. A matching run checks the sampled state, while small
timing changes can still come from desktop load or browser scheduling.

## TIMBER! validation on 2026-12-11

The original 169.9-second drive passed offline schedule validation for 7,382
frames and 4,242 steps. Two independent runs of each short window used
Chromium 156 on AMD Radeon gfx1150 via ANGLE OpenGL 4.6 at 3223 × 1727.
Each pair matched every frame signature, including the lead-in. These are
same-build repeatability measurements.

| Window  | Measured frames | Median FPS | Callback p95 (ms) | Max frame wall (ms) |
| ------- | --------------: | ---------: | ----------------: | ------------------: |
| Grid A  |              38 |       26.4 |             155.0 |               512.3 |
| Grid B  |              38 |       19.4 |             254.8 |               521.9 |
| Final A |              66 |       39.7 |              44.2 |                47.2 |
| Final B |              66 |       35.3 |              41.8 |                53.2 |

The grid window above restored six opponents. The replay produced 177
fragments and 24 explosion sprites versus 173 and zero in the recording.
In grid B, source frame 129 took 521.9 ms including 426.9 ms in collision
response and 54.0 ms in guards over one step with 27 retry rounds. The
original frame took 39.9 ms. Use this extra crash as a repeatable stress
case for PERF-41. It does not establish a regression in the user's drive.

The [PED-18 follow-up](ped18-contact-squeeze.md) resolves the extra explosion
and response stall. The first changed signature against this historical
baseline is expected at frame 126. Use a fresh baseline for subsequent timing
comparisons.

The final window restored three active opponents. Peak player position error
was 1.32 world units and the replay counted 46 retry rounds versus 457 in
the recording. Use it for repeatable comparisons with this fresh scene.
It cannot establish the historical cost of accumulated damage.
