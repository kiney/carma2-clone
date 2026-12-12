---
id: TASK-167
title: >-
  [P1] PERF-47: Stop alternating ground and edge responses on a stationary wreck
  with hinged doors
status: done
assignee: []
created_date: '2026-12-12 00:06'
updated_date: '2026-12-12 00:38'
labels:
  - PERF-47
  - priority-1
  - topic-physics
  - topic-performance
dependencies: []
references:
  - src/physics/world-contact-admission.ts
  - src/physics/local-response.ts
  - src/physics/simulation.ts
documentation:
  - docs/timber-sustained-slowdown.md
priority: high
ordinal: 1007
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The TIMBER coupe with hinged ldoor01 and rdoor01 had identical poses over both captures. Every complete step in the second capture alternates 15 upward support groups with 15 downward edge groups, exhausting the 30-attempt budget. These contacts occur across successive predictions, outside the single-collection PED-14 filter. Excluding only the face-94 downward response for this wreck in the live debugger, with commitment guards intact, reduced the hierarchy from 90 world collections per step to six, six and then zero. PERF-46 owns the global friction starvation this amplifies.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Reproduce the repeated interaction of a body with hinged parts and a finite terrain seam in a small numerical case. Track source features, opposing impulses, final movement and sleep across steps.
- [x] #2 Resolve the conflict without asset-specific rules, blanket removal of edge contacts, disabling final guards or losing physical parts. Include real overhead, slot, ledge, reverse and moving-body controls.
- [x] #3 Validate settling and impact wake with original cars in Chromium. Compare contact iterations, friction demand, active bodies and measured callback times. Keep PED-14 and PED-18 regressions green.
<!-- AC:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Immediate world retries now preserve quiet support on a verified finite terrain crest. Swept guards, physical hinges, independent constraints and the 30-attempt budget remain intact. The captured coupe and doors reduced collection attempts from 30 every tick to 2, 2 and zero thereafter. With PERF-46 the browser reconstruction reduced median retries from 54 to 8, median callback interval from 105.6 to 35.2 ms and dropped friction rows to zero. A new collision woke the coupe. The separate severe crash, repair, build and regression checks passed. The interrupted suite was completed in batches, with only the unavailable Advanced OPTIONS fixture skipped.
<!-- SECTION:FINAL_SUMMARY:END -->
