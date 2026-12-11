---
id: TASK-164
title: >-
  [P2] PED-18: Trace extreme pedestrian bone motion and world-contact stalls in
  the TIMBER explosion replay
status: done
assignee:
  - codex
created_date: '2026-12-11 22:41'
updated_date: '2026-12-11 23:41'
labels:
  - PED-18
  - priority-2
  - topic-performance
  - topic-pedestrians
  - topic-physics
dependencies: []
documentation:
  - docs/local-response-performance.md
  - docs/replay-benchmark.md
  - docs/ped18-contact-squeeze.md
priority: high
ordinal: 2001
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
PERF-41 reproduced a roughly half-second frame in the reconstructed TIMBER grid crash. On frame 129, 70 of 340 response-time world contact and trajectory calls belong to pedestrian bones, accounting for 74–81% of their combined instrumented wall time. Peak observed bone spin reached 140298 rad/s. The reconstruction has an extra explosion absent from the source drive. Trace the first large velocity change before assigning a cause to the explosion, retained joints, contact solver or transfer from another body. PED-14 covers an earlier adjacent-face defect. PERF-24 covers wreck motion and PERF-35 covers query efficiency.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Identify the first extreme transition and owner in the matched grid window, including incoming and outgoing velocities, joints, transferred impulses and work per phase. Keep original-derived captures ignored.
- [x] #2 Add a deterministic regression and address the demonstrated cause while retaining ordinary pedestrian impacts, severing, explosion feedback, contact coverage and the full population.
- [x] #3 Compare short serial hardware replays for the grid and late drive. Report peak frame, retry work, world queries, trajectory checks and any intentional signature differences.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Trace the first impulse and body ownership in the grid reconstruction. Reproduce the mechanism independently, fix it, and verify worst frames on both production windows and relevant crash controls.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
2026-12-12. Pedestrian 45833, detached left leg 3, was trapped between Jetcar, Tbucket and the road in frame 129. No joint rows were present. The third coupled solve added 29.34 energy units despite a successful numerical result. Replaying that old packet with signed projection dissipated 0.1113 instead. A separate Nice Beaver crash showed rest drift amplifying an opening contact and high spin during retries. See docs/ped18-contact-squeeze.md for the two causal traces and browser measurements. Regression checkpoint d791ffa failed seven tests before the fix.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Corrected energy-producing mixed-direction impacts before damage, used signed support velocities for pedestrian bones, and applied the existing friction angular rule to detached limbs before retry integration. TIMBER frame 129 dropped from 529.1 ms to 28.2 and 46.6 ms. Both full-population grid runs matched all 44 signatures, diverging from the old build at frame 126 as documented. The late drive matched all 82 old signatures. Two severe crashes with actual destruction and explosions peaked at 130.4 and 119.5 ms including startup. Build and formatting passed. Full suite passed 3886 tests with one missing original Advanced OPTIONS fixture skipped. PERF-45 tracks remaining low-impulse retries.
<!-- SECTION:FINAL_SUMMARY:END -->
