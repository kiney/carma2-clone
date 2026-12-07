---
id: TASK-153
title: >-
  [P1] PHY-25: Realign attached jointed car debris on rematerialization, reset,
  and physics reactivation
status: done
assignee: []
created_date: '2026-12-07 00:45'
updated_date: '2026-12-07 01:47'
labels:
  - PHY-25
  - priority-1
  - topic-physics
  - topic-ai
  - topic-performance
dependencies: []
references:
  - src/physics/simulation.ts
  - tests/ai04-rematerialization.test.mjs
priority: high
ordinal: 1190
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Captured in Junkyard live playtest (carma-bug-2026-12-07T00-35-47-672Z.c2bug, tick 1836): opponent BUZZ (car#2) had a ball-jointed detached wing BULRWNG.DAT (part#117) attached via VehicleSimulation.debris. When BUZZ turned physics off (setCarPhysicsActive(false)) and later rematerialized 55.81 units away (rematerializePose + setCarPhysicsActive(true)), BULRWNG.DAT stayed at its old world pose [5.3, 1.1, -11.9] while BUZZ reappeared at [53.9, 1.2, 15.5] with the active ball joint intact. The 56-unit joint error swept across the map, woke 54-60 noncars, launched BULRWNG.DAT to |v|=14503 / |w|=166495, wasted BUZZ, and pinned both bodies at fraction=0 for permanent 700-1307 ms physics ticks (1 FPS).

Root cause in src/physics/simulation.ts: recover() realigned transitive jointed debris children to their joint anchors, but rematerializePose(), reset(), and setCarPhysicsActive() did not.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 rematerializePose(), reset(), recover(), and setCarPhysicsActive(car, true) (after inactivity) realign all transitively jointed debris children to their parent anchors, velocity, and actor transforms while invalidating stale contact/world-face caches.
- [x] #2 setCarPhysicsActive(car, false) removes attached jointed debris from PHIL, clears their motion/caches, and hides their standalone scene actors until reactivation.
- [x] #3 A regression test reproduces an opponent with a ball-jointed debris part deactivating, rematerializing >50 units away, and stepping physics without velocity explosions, joint drift, or noncar wake storms; npm test and npm run build pass.
- [x] #4 Preserve the relative rotation of each attached part across traffic despawn, remote motion and rematerialization.
- [x] #5 Defer car activation when its full joint hierarchy cannot acquire PHIL slots, with consistent visibility and a working retry.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Preserve joint-relative poses across car relocation, make hierarchy admission into PHIL atomic, and handle deferred placement at AI call sites. Exercise nested rotations and capacity exhaustion in headless tests and check production placement in Chromium.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Fixed PHY-25: added attachedDebrisOf() and alignAttachedDebris() in src/physics/simulation.ts and invoked them from rematerializePose(), reset(), recover(), and setCarPhysicsActive(car, true) (after inactivity). setCarPhysicsActive(car, false) now also removes attached jointed debris from PHIL, clears their motion/caches, and hides their standalone actors until reactivation. Added two procedural regressions in tests/ai04-rematerialization.test.mjs reproducing the 55.8-unit BUZZ/BULRWNG.DAT ball-joint teleport scenario. Validated with focused tests, npm run build, and full npm test (3835 pass, 0 fail, 1 skip).

Follow-up to 355b143. Jointed debris retain each parent-relative rotation across traffic despawn, remote motion, placement retries and reset. Teleports also invalidate render interpolation. The full PHIL hierarchy is admitted together. A refusal preserves the remote pose, hides the pending car and clears control forces. The AI rechecks distance and available capacity before retrying.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Chromium on original Junkyard, using captured BUZZ and BULRWNG.DAT poses, preserved 138.02 degrees of articulation. A potential 56.03-unit anchor gap was zero before and after the first physics step; no additional noncars activated. The rendered wing matched its physical pose. This was a controlled transition on SwiftShader, not a replay of every race body or a hardware performance measurement. Stock Newcity1 and Advanced Carrier2 both resumed physical opponent driving. Full npm test: 3846 passed, 1 skipped for absent Advanced OPTIONS, 0 failed. Production build and formatting checks passed.
<!-- SECTION:FINAL_SUMMARY:END -->
