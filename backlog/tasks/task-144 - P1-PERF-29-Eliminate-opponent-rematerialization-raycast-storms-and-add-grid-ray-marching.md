---
id: TASK-144
title: >-
  [P1] PERF-29: Eliminate opponent rematerialization raycast storms and add grid
  ray-marching
status: done
assignee: []
created_date: '2026-12-06 23:44'
updated_date: '2026-12-07 00:32'
labels:
  - PERF-29
  - priority-1
  - perf-phase-1
  - topic-performance
  - topic-ai
  - topic-physics
dependencies: []
references:
  - src/ai/rematerialization-ground.ts
  - src/main.ts
  - src/physics/simulation.ts
  - src/world.ts
  - src/ai/fallen-world.ts
  - docs/c2-ai-pursuit-re.md
  - tests/rematerialization-ground.test.mjs
  - tests/ai04-rematerialization.test.mjs
  - tests/ai-native-fallen.test.mjs
priority: high
ordinal: 1203
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Opponent rematerialization and airborne checks cause severe single-frame FPS spikes:

1. 20x identical raycast loop in src/ai/rematerialization-ground.ts (L74-86):
   - When the downward ray from y+100 hits the road (second.fraction <= 1), alignNativeRematerializationGround enters a do...while (count < 20) loop calling query(origin, direction) with a constant origin (y - 95) and constant direction (0, -5.01, 0).
   - As verified in docs/c2-ai-pursuit-re.md (L116-117), original C2 HW 0x4a8728-0x4a87a7 really never updates working Y in this loop.
   - On nearly every open road attempt, this fires 22 WorldCollision.raycast() calls (2 + 20). Across up to 24 placement retries (src/ai/rematerialization-state.ts L105-140), a SINGLE opponent executes up to 528 world raycasts in one frame.

2. Unpruned O(N_phil) full-hull scan in src/physics/simulation.ts (testCarPlacement, L2660-2740):
   - Called on every rematerialization retry (up to 24x per opponent in one frame).
   - Calls facesNearBody(), rebuilds a children map over [...debris, ...noncars], and loops over ALL phil.registeredBodies (up to 100), calling transformHulls(body, local) + sensiblePlaceBounds() on every body with zero spatial/AABB pruning.

3. Coarse full-segment AABB in WorldCollision.raycast() (src/world.ts L2122-2161):
   - Used by rematerialization, AI visibility checks (50-unit rays in src/ai/visibility.ts), pursuit (35-unit rays in src/ai/pursuit-state.ts), and airborne hasFallenOffWorld probes (up to 66 nativeYBelow calls/frame per airborne rival in src/ai/fallen-world.ts L69-107).
   - Queries a single world AABB spanning the entire diagonal ray segment instead of traversing only the grid cells intersected by the ray.

Scope and constraints:
- Preserve exact C2 numerical outputs for alignNativeRematerializationGround (including count = 21 on miss and the exact Float32 fraction formula) and keep existing tests/rematerialization-ground.test.mjs passing even when tests pass stateful mock ray callbacks.
- Preserve testCarPlacement collision/obstruction semantics and nativeYBelow / raycast exact hit-distance semantics.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Production opponent rematerialization executes at most 3 world raycasts per ground-alignment attempt (down from 22) while returning numerically identical pose, normal, and fraction; tests/rematerialization-ground.test.mjs passes unchanged.
- [x] #2 WorldCollision.raycast uses 2D grid ray-marching (and single-cell lookup for vertical rays) with identical hit results to the previous full-AABB scan.
- [x] #3 VehicleSimulation.testCarPlacement skips distant PHIL bodies via fast bounding-sphere/AABB pre-filtering without calling transformHulls on non-overlapping bodies.
- [x] #4 Relevant AI/world/placement tests, full npm test, and npm run build pass without regressions.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Read src/ai/rematerialization-ground.ts, src/main.ts L3120-3145 (rayFraction callback), src/physics/simulation.ts L2660-2775 (testCarPlacement), src/world.ts L2080-2170 (nativeYBelow & raycast), and tests/rematerialization-ground.test.mjs.
2. Eliminate redundant identical raycasts during rematerialization without breaking stateful test mocks:
   - In src/main.ts (where rayFraction wraps collision.raycast for opponentFleet, L3126-3130), or via a small pure-ray memoizer scoped to a single rematerialization attempt, cache the last (ox, oy, oz, dx, dy, dz) -> { fraction, normal } result.
   - Since world geometry does not mutate during a synchronous alignNativeRematerializationGround() call, the 19 identical retries at (x, y-95, z) return the cached miss in O(1) with identical Float32 math, cutting 22 raycasts to 3 (~7.3x reduction) while tests/rematerialization-ground.test.mjs with custom callbacks still sees exact original behavior.
   - Also check if alignNativeRematerializationGround allocates unnecessary Vector3s inside the loop and avoid allocating inside repeated iterations.
3. Add broadphase AABB pre-filtering to testCarPlacement() (src/physics/simulation.ts L2660-2740):
   - Before calling transformHulls(other, ...) for each body in phil.registeredBodies, compute a fast conservative world-space bounding sphere or AABB check from other.state.position + cached model/hull radius against the candidate car bounds. Skip bodies that cannot possibly overlap before transforming any hull.
   - Avoid rebuilding the children map if no attachments exist or build it once lazily.
4. Upgrade WorldCollision.raycast() (src/world.ts L2122-2161) to 2D DDA grid ray-marching over the static surface grid cells:
   - Step along the XZ grid cells crossed by the ray segment (clamped to grid bounds) instead of collecting every cell in the full diagonal bounding box.
   - Track best hit fraction t so cells strictly beyond the current closest hit can be skipped early (preserve exact tie-breaking/material filtering semantics of the existing raycast).
   - For vertical rays (dx === 0 && dz === 0, which includes rematerialization and nativeYBelow), query only the single cell containing (ox, oz).
5. Add unit tests verifying:
   - Grid ray-marching matches brute-force AABB raycast on diagonal, vertical, multi-cell, and dynamic-actor cases, while visiting far fewer cells/triangles.
   - Production rematerialization invokes WorldCollision.raycast at most 3 times per attempt instead of 22, with identical aligned pose/fraction.
   - testCarPlacement produces identical blocked/clear outcomes while skipping distant PHIL bodies.
6. Run tests/rematerialization-ground.test.mjs, tests/ai04-rematerialization.test.mjs, tests/ai-native-fallen.test.mjs, tests/world.test.mjs, npm test, and npm run build.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Production alignment uses two or three world queries per attempt and preserves the Float32 pose and count-21 miss result. The placement prefilter compares native stationary bounds before any distant hull transformation, including attached descendants and mutable geometry. Ordinary rays traverse an XZ supercover with legacy distance tie order, dynamic snapshots and single-cell vertical queries. The diagonal regression visited 94/400 cells and tested 188/800 triangles. Production build and full integrated suite passed (3833 passed, 1 skipped for absent Advanced OPTIONS). Chromium verified Stock/Advanced opponent recovery, four-car collisions, and grounded/airborne Porker2 splits and repair. Browser reports are under ignored artifacts/perf-phase-1/.
<!-- SECTION:NOTES:END -->
