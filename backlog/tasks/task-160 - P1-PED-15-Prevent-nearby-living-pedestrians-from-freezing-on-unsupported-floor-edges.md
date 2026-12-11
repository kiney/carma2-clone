---
id: TASK-160
title: >-
  [P1] PED-15: Prevent nearby living pedestrians from freezing on unsupported
  floor edges
status: next
assignee: []
created_date: '2026-12-11 21:45'
labels:
  - PED-15
  - priority-1
  - topic-pedestrians
  - topic-physics
dependencies: []
references:
  - src/ped-native-proximity.ts
  - src/ped-ordinary-steering.ts
  - src/ped-native-runtime.ts
documentation:
  - docs/c2-ped-proximity-re.md
priority: high
ordinal: 1004
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Reproduced on the Stock TIMBER! Eagle 3 Blue playtest at game time 169891 ms on 2026-12-11. Of 580 owners, 25 were processed, none exhausted, and 5 of 24 living processed pedestrians had stale native animation clocks. Owners 252, 253, 256, 261 and 262 were stuck for 3328, 36532, 34386, 3773 and 36731 ms respectively. The capture independently shows exactly unchanged root positions across 83, 914, 860, 95 and 919 consecutive committed ticks. Owners 252 and 261 were in the camera view. All five had movement enabled, ordinary move 30, no steering readiness and only source-proximity-unchecked-negative-prepared-group-storage in their diagnostics. The diagnostic is cumulative and also exists on a recovered owner. The excluded-floor scan rejects negative prepared groups, steering clears readiness and prepareFrame can return before advancing the pose. Verify the failing branch on a per-frame fixture. This affects admitted bodies and is distinct from PED-10 activation and the distant retained poses of PERF-04.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Reproduce repeated failed preparation on a finite excluded floor with a negative group, with a working neighboring pedestrian as control. Confirm the per-visit cause and verify motion and animation can progress over repeated visits.
- [ ] #2 Implement a safe, bounded gameplay fallback with valid coordinate-space handling. Do not dereference invalid groups or map them arbitrarily to group zero. Preserve edge avoidance, grounding, fear, contact, recovery and kill ownership. Document any modern behavior.
- [ ] #3 Validate TIMBER! and a second scene with nearby actors, stale clock counts, frame-time distribution and ordinary hit regressions. Keep the active process box and the paused player scene intact.
<!-- AC:END -->
