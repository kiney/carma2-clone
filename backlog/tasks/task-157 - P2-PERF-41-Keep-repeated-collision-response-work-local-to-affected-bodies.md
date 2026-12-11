---
id: TASK-157
title: '[P2] PERF-41: Keep repeated collision response work local to affected bodies'
status: backlog
assignee: []
created_date: '2026-12-11 21:15'
updated_date: '2026-12-11 21:36'
labels:
  - PERF-41
  - priority-2
  - topic-performance
  - topic-physics
  - topic-destruction
dependencies: []
references:
  - src/physics/local-response.ts
  - src/physics/simulation.ts
  - docs/local-response-performance.md
documentation:
  - docs/impact-frame-time-audit.md
priority: high
ordinal: 2001
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The local response scheduler still rebuilds full input, membership and joint views on refresh. Each solve visits all active cars for structural sync and retains quiet state across the roster, including hull bounds scans. Seed ordering also repeatedly searches parent joints. This can multiply unrelated work during pile-ups. The small audit crash showed many sync calls but little elapsed time there. Qualify this on a dense changed ring before optimizing. PERF-33 owns geometry and pair caches, PERF-34 owns the numerical solve.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Measure a fixed contact ring with and without unrelated resting bodies. Attribute scans, structural visits, hull bounds reads, retries and elapsed time independently of SAT and the solver.
- [ ] #2 On tracked local changes, unrelated bodies no longer require repeated structural and quiet-bound recomputation per response. Verify conservative refresh after arbitrary callbacks, membership changes and world mutations.
- [ ] #3 Preserve ordering, wake and sleep, contact admission, split, sever, attachment, repair and PHIL transitions. Document deterministic regressions and short production crash comparisons with full scene populations.
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
PERF-39 severe Eagle3 production runs on 2026-12-11 both peaked on tick 38. Response took 105.3 and 169.2 ms with 25 and 32 retry rounds. The longer run counted 104 accepted rows and 25 bodies at peak. Profile this loop first, separating refresh from contact creation, damage and numerical solves. See docs/bug-captures.md. The dominant child operation remains unknown.
<!-- SECTION:NOTES:END -->
