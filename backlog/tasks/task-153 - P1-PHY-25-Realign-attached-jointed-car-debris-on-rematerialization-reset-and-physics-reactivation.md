---
id: TASK-153
title: >-
  [P1] PHY-25: Realign attached jointed car debris on rematerialization, reset,
  and physics reactivation
status: done
assignee: []
created_date: '2026-12-07 00:45'
updated_date: '2026-12-07 00:54'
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
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Fixed PHY-25: added attachedDebrisOf() and alignAttachedDebris() in src/physics/simulation.ts and invoked them from rematerializePose(), reset(), recover(), and setCarPhysicsActive(car, true) (after inactivity). setCarPhysicsActive(car, false) now also removes attached jointed debris from PHIL, clears their motion/caches, and hides their standalone actors until reactivation. Added two procedural regressions in tests/ai04-rematerialization.test.mjs reproducing the 55.8-unit BUZZ/BULRWNG.DAT ball-joint teleport scenario. Validated with focused tests, npm run build, and full npm test (3835 pass, 0 fail, 1 skip).
<!-- SECTION:NOTES:END -->
