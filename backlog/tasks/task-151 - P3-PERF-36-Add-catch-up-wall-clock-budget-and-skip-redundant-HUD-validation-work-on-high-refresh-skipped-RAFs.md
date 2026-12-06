---
id: TASK-151
title: >-
  [P3] PERF-36: Add catch-up wall-clock budget and skip redundant HUD/validation
  work on high-refresh skipped RAFs
status: backlog
assignee: []
created_date: '2026-12-06 23:47'
labels:
  - PERF-36
  - priority-3
  - perf-phase-3
  - topic-performance
  - topic-physics
  - topic-rendering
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
priority: medium
ordinal: 3201
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Two frame-pacing mechanisms amplify single-frame stalls into sustained multi-frame FPS drops or waste CPU on high-refresh monitors:

1. Multi-step physics catch-up spiral-of-death (src/frame-period.ts, src/physics/frame-window.ts, src/physics/simulation.ts):
   - NativeFramePeriodClock.advance() (src/frame-period.ts L72-106) reproduces original C2 HW 0x4923d0 (see docs/c2-timebase-re.md): a stall in 200-500 ms (or >500 ms via the preserved signed error feedback) inflates framePeriodMs up to 1000 ms.
   - planPhysicsFrameWindow() (src/physics/frame-window.ts L45-48) then schedules up to PHYSICS_WINDOW_MAX_STEPS = 5 consecutive 40 ms physics steps inside a single requestAnimationFrame callback (simulation.ts L3880-3883).
   - If a crowded scene takes >40 ms per physics tick, running 5 ticks back-to-back takes >200 ms, which makes the NEXT frame immediately request another 5 ticks, locking the browser into a sustained spiral-of-death stall instead of recovering smoothly.

2. Redundant HUD/minimap/validation work on skipped high-refresh RAFs (src/game-clock.ts & src/main.ts):
   - BrowserGameClock.sample() (src/game-clock.ts L66-75) enforces a 10 ms gameplay cadence gate (returns null on 120-240 Hz displays when elapsed < 10 ms).
   - On those skipped RAFs (gameFrame === null), animate() (src/main.ts L3960-4553) still executes full HUD DOM writes (L4404-4461), full 2D feedbackCanvas clearRect (L4462), full drawMap() minimap redraw (L4444), and full NonCarRenderBatch.update() deep validation (L4510), even though game state did not advance.
   - Also note clock-source inconsistency: animate() passes performance.now() to gameClock.sample() (L3970) while passing RAF timestamp now to bugCapture.beginFrame() and renderFps.sample() (L3962, L3980).

Scope and constraints:
- MUST preserve existing unit-test contracts for NativeFramePeriodClock (tests/frame-period.test.mjs), BrowserGameClock (tests/game-clock.test.mjs), and planPhysicsFrameWindow (tests/physics-frame-window.test.mjs) under normal/deterministic stepping.
- Any wall-clock catch-up cutoff must be explicitly labeled as a browser frame-pacing safeguard (analogous to the 10 ms browser cadence gate in docs/c2-timebase-re.md), must ALWAYS complete at least 1 physics step per due frame so simulation never freezes, and must not break fixed-step deterministic tests that omit a wall-clock budget.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 VehicleSimulation.updateFrame supports an optional wall-clock catch-up budget used by src/main.ts so multi-step catch-up bursts never starve RAF delivery while always completing at least 1 step and preserving deterministic behavior when the budget is omitted.
- [ ] #2 When BrowserGameClock skips a gameplay frame on high-refresh displays (gameFrame === null), src/main.ts skips redundant HUD DOM updates, minimap redraws, and noncar batch re-validation.
- [ ] #3 docs/c2-timebase-re.md documents the browser wall-clock safeguard, and tests/frame-period.test.mjs, tests/game-clock.test.mjs, tests/physics-frame-window.test.mjs, npm test, and npm run build pass.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Read src/frame-period.ts, src/game-clock.ts, src/physics/frame-window.ts, src/physics/simulation.ts (updateFrame L3864-3918), src/main.ts (animate L3960-4553), docs/c2-timebase-re.md, and tests/frame-period.test.mjs + tests/game-clock.test.mjs + tests/physics-frame-window.test.mjs.
2. Add an optional browser wall-clock catch-up budget to VehicleSimulation.updateFrame() (src/physics/simulation.ts):
   - Accept an optional parameter/option such as maxWallClockMs?: number (e.g., 45 ms in main.ts browser loop; undefined in deterministic headless tests so unit tests remain 100% deterministic).
   - Always run at least 1 physics step if planPhysicsFrameWindow() scheduled >= 1 steps.
   - Before starting step index >= 1 inside the same RAF, check (performance.now() - startWall >= maxWallClockMs); if exceeded, stop stepping early for this RAF, record the skipped/deferred ms accurately in the returned window stats, and let the next RAF continue smoothly without freezing the browser tab.
   - Document this browser safeguard clearly in docs/c2-timebase-re.md.
3. Skip state-unchanged work on high-refresh skipped RAFs (gameFrame === null) in src/main.ts:
   - When !gameFrame && !cameraNeedsReset, skip redundant HUD text updates (speed/damage/timer/laps/credits/checkpoint), skip drawMap() redraw, skip feedbackCanvas.clearRect() when no wasted overlay is active, and skip NonCarRenderBatch.update() (scene noncars cannot change state when no gameplay tick ran).
   - Keep camera/renderPoses interpolation and WebGL rendering active so high-refresh motion stays smooth (or verify whether renderAlpha changes when !gameFrame).
4. Add unit tests for the optional wall-clock catch-up cutoff in tests/physics-frame-window.test.mjs (verifying >= 1 step always runs, budget caps multi-step bursts, and omitted budget preserves exact 5-step behavior).
5. Run tests/frame-period.test.mjs, tests/game-clock.test.mjs, tests/physics-frame-window.test.mjs, npm test, and npm run build.
<!-- SECTION:PLAN:END -->
