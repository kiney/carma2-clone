---
id: TASK-151
title: '[P1] PERF-36: Bound physics catch-up after an expensive frame'
status: done
assignee: []
created_date: '2026-12-06 23:47'
updated_date: '2026-12-11 21:28'
labels:
  - PERF-36
  - topic-performance
  - topic-physics
  - priority-1
dependencies: []
references:
  - src/frame-period.ts
  - src/game-clock.ts
  - src/physics/frame-window.ts
  - src/main.ts
  - docs/c2-timebase-re.md
  - tests/frame-period.test.mjs
  - tests/game-clock.test.mjs
  - tests/physics-frame-window.test.mjs
documentation:
  - docs/impact-frame-time-audit.md
priority: high
ordinal: 1002
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A long simulation or presentation frame can lead to five consecutive fixed 40 ms steps in a single animation callback. NativeFramePeriodClock.advance applies smoothing and signed prediction error with a 10–1000 ms clamp. planPhysicsFrameWindow uses absolute race time and the previous completed tick. VehicleSimulation.updateFrame currently executes the entire plan before returning to the browser.

In the pre-PHY-25 Junkyard hardware capture, one 796.7 ms step preceded two five-step frames with 4744.7 and 4403.1 ms of measured step time. PHY-25 corrected that specific trigger. The same scheduler still runs on 78ee672. In a short current crash five subsequent steps cost only 17.6 ms together. Keep cheap catch-up and ordinary deterministic timing intact. A browser budget can interrupt only between ticks. A single runaway tick needs its own cause fixed.

The high-refresh HUD and NONCAR work moved to PERF-37 / TASK-152. Preserve the native clock and document any browser-only loss of simulation time.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 docs/c2-timebase-re.md documents the browser wall-clock safeguard, and tests/frame-period.test.mjs, tests/game-clock.test.mjs, tests/physics-frame-window.test.mjs, npm test, and npm run build pass.
- [x] #2 Use a controlled clock to demonstrate zero steps when none are due, at least one when due, all five when cheap and no further step after the browser budget is spent. The unbudgeted path retains the original deterministic results.
- [x] #3 Account for actual completed ticks, interpolation, camera contacts, elapsed time and resynchronization without double-counting skipped time. Verify frame-final crush, effects, damage, timer, powerups, AI and pedestrian callbacks across overload, recovery and pause.
- [x] #4 Compare a short production crash and a controlled expensive-step sequence before and after. Report longest frame, consecutive frames above 200 ms, recovery, completed steps and skipped simulation time. A faster display obtained by silently dropping gameplay fails.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Freeze a timing regression using a predictable cost sequence and the historical Junkyard tick costs. Simulate clock readings without real multi-second waits.
2. Apply the budget only in browser scheduling. Derive the returned physics window and all consumers from actual completed work. Explain the time-loss policy and tradeoff in docs/c2-timebase-re.md.
3. Validate ordinary and overloaded windows, full tests, build and a short rendered crash. Keep this checkpoint independent of the first-use shader fix.
<!-- SECTION:PLAN:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Browser scheduling stops between due ticks after 40 ms and reports deferred steps separately from confirmed resync skips. All four new timing regressions failed before and passed after the fix. Full suite 3850 passed, one skipped, production build and Chromium timebase passed. AMD crash and injected overload probes verified step and callback ownership. A single slow tick can still block. See docs/c2-timebase-re.md.
<!-- SECTION:FINAL_SUMMARY:END -->
