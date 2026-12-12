---
id: TASK-166
title: >-
  [P1] PERF-46: Prevent repeated contacts from starving unrelated bodies of
  friction and sleep
status: done
assignee: []
created_date: '2026-12-12 00:06'
updated_date: '2026-12-12 00:32'
labels:
  - PERF-46
  - priority-1
  - topic-physics
  - topic-performance
dependencies: []
references:
  - src/physics/contact.ts
  - src/physics/quiet-state.ts
documentation:
  - docs/timber-sustained-slowdown.md
priority: high
ordinal: 1006
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
TIMBER production playtest on ad49f40. All 1,000 complete steps in the second capture exceeded the shared 50-row friction pool. Median demand was 137 eligible contacts. The wreck and two doors produced 66 and took 40 of the first 50 slots at the median. No loose scenery body reached those 50 slots in any step, even with 12–17 contacting props. After separately settling the wreck, the pool still overflowed. Processing overflow temporarily in the debugger let ten persistently moving index-14 props sleep within four steps. Prioritize this cross-body amplification over broad optimization. PERF-47 covers the specific terrain conflict. PERF-45 covers low-impulse convergence.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Reproduce competing contact groups and a late sliding prop with a controlled floor, including both traversal orders. Verify the effect on accepted impulses, collision flags, sleep, wake and continued sliding on genuine low-friction surfaces.
- [x] #2 Provide bounded deferred friction for independent bodies under heavy retries. Preserve ordinary unsaturated ordering, basis and lever semantics, rejection and removal rules. Document the browser deviation from the original pool and reconcile the quiet flag calculation.
- [x] #3 Compare sustained active-body, friction, retry and frame-time distributions in a production browser after repeated destruction. Verify damage, repair and renewed impacts, with a regression for the debugger control.
<!-- AC:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Kept deferred ordering and bounded each rigid state to 50 admissions per tick, with a pair eligible while either participant has capacity. Quiet flags and solver-local velocities come from the retained entries. The controlled TIMBER reconstruction went from ten constantly active scenery bodies to zero by step 13. Median dropped rows fell from 73 to zero and median retries from 54 to 37. PERF-47 still reproduces the separate wreck loop. The 32-body regression also verifies wake. Production build and severe crash, deformation and repair passed. The six local server checks denied loopback by the sandbox passed on rerun outside it. One missing original fixture was skipped.
<!-- SECTION:FINAL_SUMMARY:END -->
