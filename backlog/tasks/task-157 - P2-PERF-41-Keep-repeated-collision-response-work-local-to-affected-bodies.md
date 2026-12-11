---
id: TASK-157
title: '[P2] PERF-41: Keep repeated collision response work local to affected bodies'
status: done
assignee:
  - codex
created_date: '2026-12-11 21:15'
updated_date: '2026-12-11 22:43'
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
- [x] #1 Measure a fixed contact ring with and without unrelated resting bodies. Attribute scans, structural visits, hull bounds reads, retries and elapsed time independently of SAT and the solver.
- [x] #2 On tracked local changes, unrelated bodies no longer require repeated structural and quiet-bound recomputation per response. Verify conservative refresh after arbitrary callbacks, membership changes and world mutations.
- [x] #3 Preserve ordering, wake and sleep, contact admission, split, sever, attachment, repair and PHIL transitions. Document deterministic regressions and short production crash comparisons with full scene populations.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Profile the matched TIMBER grid response and measure unrelated work in a fixed ring. Make repeated structural, quiet and scheduler work local where ownership is known, retaining conservative invalidation across arbitrary callbacks and topology changes. Verify physics regressions and compare serial production replays.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
PERF-39 severe Eagle3 production runs on 2026-12-11 both peaked on tick 38. Response took 105.3 and 169.2 ms with 25 and 32 retry rounds. The longer run counted 104 accepted rows and 25 bodies at peak. Profile this loop first, separating refresh from contact creation, damage and numerical solves. See docs/bug-captures.md. The dominant child operation remains unknown.

PERF-44 on 2026-12-11 provides a repeatable TIMBER! grid stress case in docs/replay-benchmark.md. Two runs matched all 44 frame signatures including warm-up, with maximum wall times of 512.3 and 521.9 ms. Frame 129 of run B took 426.9 ms in response with 27 retry rounds. The fresh scene generated an extra explosion versus the historical drive. Profile child operations before attributing the stall to any specific refresh pass.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
PERF-41 reuses active joint data, stable contact preparation and sealed quiet bounds. Both damage barriers check for structural changes across all active cars. Full post-solve checks remain. With 34 extra sleepers the controlled response now takes 72 input visits instead of 108, zero repeated quiet bounds reads and zero structural sync calls. Build, formatting and 619 targeted tests passed. The TIMBER grid and late-drive comparisons matched 44 and 82 signatures. On grid frame 129 input visits fell from 2646 to 1459 and quiet bounds reads from 546 to 29. A roughly half-second stall persists. See docs/local-response-performance.md and PED-18 for extreme bone motion in the reconstructed explosion. Median FPS remains variable.
<!-- SECTION:FINAL_SUMMARY:END -->
