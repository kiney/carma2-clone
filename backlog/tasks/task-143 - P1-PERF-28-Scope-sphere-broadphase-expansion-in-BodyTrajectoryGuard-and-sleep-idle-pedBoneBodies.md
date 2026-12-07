---
id: TASK-143
title: >-
  [P1] PERF-28: Scope sphere broadphase expansion in BodyTrajectoryGuard and
  sleep idle pedBoneBodies
status: done
assignee: []
created_date: '2026-12-06 23:44'
updated_date: '2026-12-07 00:17'
labels:
  - PERF-28
  - priority-1
  - perf-phase-1
  - topic-performance
  - topic-physics
  - topic-pedestrians
dependencies: []
references:
  - src/physics/pair-guard.ts
  - src/ped-native-runtime.ts
  - src/physics/simulation.ts
  - tests/pair-guard.test.mjs
  - tests/adaptive-pair-guard.test.mjs
  - tests/ped-bone-simulation.test.mjs
priority: high
ordinal: 1202
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Two interacting defects cause a permanent physics slowdown as soon as a single spherical pedestrian bone (severed limb) is active in the scene:

1. Global hasSphere fast-path defeat in src/physics/pair-guard.ts (BodyTrajectoryGuard.run, L786-816):
   - Line 786 computes: const hasSphere = bodies.some(isNativeSphereBody).
   - Line 790 gates the constant-pose immovable tight-bounds fast path on !hasSphere.
   - As soon as EVEN ONE spherical pedBoneBody is registered in allBodies(), every immovable body in the entire simulation (all passive pedBodies and all sleeping noncars) loses its tight static AABB and falls through to L801-815, which runs 5-sample COM trajectory evaluation ([0, 0.25, 0.5, 0.75, 1]), allocates Vector3/Box3 per sample, and inflates every box by radius(body) + 2 * centerOfMass.length(). This bloats broadphase candidate pairs across the whole level.

2. Severed pedBoneBodies remain active (headerState = 2) forever while in scope:
   - In src/ped-native-runtime.ts (commitBone, L1328-1330), severed bones are activated with { flag2: false }.
   - In src/physics/simulation.ts (finishPedFrame, L3745-3750), transitioning a bone to passive (makePassive) requires (body.doNothing && (header.flags & 2)). Because flag2 is false, settled severed limbs stay headerState = 2 (active) until the pedestrian leaves processDistance.
   - While active, simulation.ts runs preparePedBonePhysics() (L3370-3407) and finishPedBoneQuiet() (L3642-3707) on settled bones every physics tick, and calls syncActor(body) TWICE per tick for every pedBoneBody (once in step() at L6611 and again in finishPedFrame() at L3744).

Scope and constraints:
- Preserve exact sphere-contact and sphere-guard coverage: pairs involving a sphere body must keep the conservative envelope needed for float/tolerance contacts.
- Preserve pedestrian severing visuals, blood/awards, and bone collisions when a car/prop strikes a settled severed limb (waking on contact). Note project policy (2026-10-30): modern pedestrian physics optimizations are explicitly allowed while preserving assets, severing, damage, and effects.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 In BodyTrajectoryGuard.run, the presence of a sphere body no longer disables the constant-pose immovable fast path for non-sphere immovable bodies; sphere collision guard accuracy is preserved.
- [x] #2 Duplicate syncActor() calls per tick for pedBoneBodies are eliminated, and settled/quiet severed bone bodies do not consume active per-tick world/force work while still waking cleanly on impact.
- [x] #3 Targeted tests (pair-guard, adaptive-pair-guard, sphere-contact, ped-bone-simulation), full npm test, and npm run build pass without regressions.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Read src/physics/pair-guard.ts L760-850, src/ped-native-runtime.ts around L1310-1360, and src/physics/simulation.ts around L3370-3407, L3642-3760, and L6605-6645.
2. Fix the hasSphere global defeat in BodyTrajectoryGuard.run (src/physics/pair-guard.ts):
   - Remove the global !hasSphere check from the immovable constant-pose fast path (L790) so immovable non-sphere bodies ALWAYS keep their tight hull bounds.
   - Keep the conservative expanded envelope strictly on sphere bodies themselves (and if a sphere needs extra clearance against immovable boxes, expand ONLY the sphere body bounds by the required tolerance margin rather than expanding every immovable body in the world).
   - Also hoist/cache radius(body) per hull revision (or compute from cached bounds) instead of re-scanning every vertex of every hull on every tick in L812 and L536-537.
3. Prevent settled pedBoneBodies from staying permanently active and remove duplicate syncActor():
   - Inspect why commitBone passes flag2: false and check tests/ped-bone-simulation.test.mjs and tests/ped-bone-body.test.mjs to verify what native tests assert about header.flags & 2.
   - If a bone is quiet/sleeping (body.doNothing === true and zero velocity/omega), ensure it skips active force integration / world sweep work (or cleanly transitions to passive/immovable with wake-on-pair-contact) without breaking existing bone-pool or native-flag tests.
   - Remove the redundant second this.syncActor(body) call for pedBoneBodies (keep one authoritative sync after the final pose write).
4. Add unit/regression tests in tests/pair-guard.test.mjs (or a new focused test) proving:
   - Adding a sphere body to BodyTrajectoryGuard.run does NOT expand or invalidate tight bounds of unrelated immovable bodies.
   - Sphere-vs-immovable and sphere-vs-moving guard fractions remain conservative and unchanged.
   - Settled pedBoneBodies do not run redundant syncActor or full active world sweeps every tick, yet wake/react properly if hit.
5. Run node --import tsx tests/pair-guard.test.mjs, tests/adaptive-pair-guard.test.mjs, tests/ped-bone-simulation.test.mjs, npm test, and npm run build.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Scoped the joint sphere-probe margin to sphere envelopes and kept static hull bounds tight. Idle severed bodies skip free-force and quiet work, wake on contact or external velocity, and publish one actor pose per tick. Focused pair, sphere, quiet and wake regressions pass. Full suite: 3807 passed, 1 skipped. Production build passes. Isolated Chromium on Stock and Advanced observed actual Eagle contacts with HEAD and BOX, road support, and release of both headers. The drive fixture now applies throttle after unpausing and isolates background traffic.
<!-- SECTION:NOTES:END -->
