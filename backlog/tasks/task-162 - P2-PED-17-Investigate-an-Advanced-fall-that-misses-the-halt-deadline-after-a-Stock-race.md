---
id: TASK-162
title: >-
  [P2] PED-17: Investigate an Advanced fall that misses the halt deadline after
  a Stock race
status: backlog
assignee: []
created_date: '2026-12-11 21:58'
labels:
  - PED-17
  - priority-2
  - topic-pedestrians
  - topic-physics
dependencies: []
references:
  - tests/browser-ped-recovery.mjs
  - src/physics/ped-halt.ts
documentation:
  - docs/ped07-production-integration.md
priority: high
ordinal: 2009
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Reproduced before and after PED-15 on 2026-12-11. The ordinary Stock then Advanced Newcity1 browser recovery sequence selects ped-holidahe-92 in the Advanced case. The controlled one-unit lift activates move 72. At step 120 it is still active, speed 0.0369, quiet 0, with no halt callback. Full per-case reports were identical between builds. Advanced alone selects ped-spec3-5 and recovers in 91 steps. The shared random stream persists across race loads and the test seeds after selection and population generation. This is separate from the unsupported floor edge problem. Determine whether continuing motion is physical or a settling defect.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Preserve the two-race setup alongside an isolated control. Identify the selected owner, floor, contact impulses, quiet state and motion over a bounded extension.
- [ ] #2 Fix any confirmed settling or fixture defect with a reproducible regression. Keep the existing accepted-halt test and verify genuine moving and sloped contacts, grounded recovery and the single completion callback.
<!-- AC:END -->
