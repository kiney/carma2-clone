---
id: TASK-165
title: >-
  [P2] PERF-45: Reduce repeated low-impulse responses of settled or trapped
  debris
status: backlog
assignee: []
created_date: '2026-12-11 23:39'
labels:
  - PERF-45
  - priority-2
  - topic-performance
  - topic-physics
dependencies: []
references:
  - src/physics/local-response.ts
documentation:
  - docs/ped18-contact-squeeze.md
priority: high
ordinal: 2008
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
After PED-18 the severe Eagle3 and wideboy test on Stock Nice Beaver no longer produced extreme spin in detached limbs. Two 3.1 s runs still needed 635 and 1055 response retries. The latter includes a floor support on a detached limb with 30 rounds, impulse per row decaying to about 0.000005. A separate vehicle part alternates between the road and wideboy. Measure this residual work separately from PERF-33 pair guarding, PERF-41 bookkeeping and the fixed WORLD joint problem in PERF-25.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Characterize contact convergence and solver costs in a small repeatable floor and trapped part fixture. Confirm useful contact forces, wake and sleep behavior.
- [ ] #2 Reduce repeated collection and solving while preserving strong hits, changing supports, real joint motion, damage callbacks, PHIL lifetime and final swept collision guards.
- [ ] #3 Compare severe crash and ordinary driving hardware frame distributions, retry counts and traces. Keep the PED-18 energy and contact controls green.
<!-- AC:END -->
