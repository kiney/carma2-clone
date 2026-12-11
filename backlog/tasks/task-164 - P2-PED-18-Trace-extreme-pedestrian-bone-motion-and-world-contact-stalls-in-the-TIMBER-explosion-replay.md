---
id: TASK-164
title: >-
  [P2] PED-18: Trace extreme pedestrian bone motion and world-contact stalls in
  the TIMBER explosion replay
status: backlog
assignee: []
created_date: '2026-12-11 22:41'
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
priority: high
ordinal: 2001
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
PERF-41 reproduced a roughly half-second frame in the reconstructed TIMBER grid crash. On frame 129, 70 of 340 response-time world contact and trajectory calls belong to pedestrian bones, accounting for 74–81% of their combined instrumented wall time. Peak observed bone spin reached 140298 rad/s. The reconstruction has an extra explosion absent from the source drive. Trace the first large velocity change before assigning a cause to the explosion, retained joints, contact solver or transfer from another body. PED-14 covers an earlier adjacent-face defect. PERF-24 covers wreck motion and PERF-35 covers query efficiency.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Identify the first extreme transition and owner in the matched grid window, including incoming and outgoing velocities, joints, transferred impulses and work per phase. Keep original-derived captures ignored.
- [ ] #2 Add a deterministic regression and address the demonstrated cause while retaining ordinary pedestrian impacts, severing, explosion feedback, contact coverage and the full population.
- [ ] #3 Compare short serial hardware replays for the grid and late drive. Report peak frame, retry work, world queries, trajectory checks and any intentional signature differences.
<!-- AC:END -->
