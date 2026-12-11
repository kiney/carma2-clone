---
id: TASK-158
title: >-
  [P2] PERF-42: Avoid repeated collision-shape crush preparation within one
  impact
status: backlog
assignee: []
created_date: '2026-12-11 21:15'
labels:
  - PERF-42
  - priority-2
  - topic-performance
  - topic-destruction
  - topic-physics
dependencies: []
references:
  - src/damage.ts
  - src/physics/crush.ts
  - tests/damage.test.mjs
documentation:
  - docs/impact-frame-time-audit.md
priority: high
ordinal: 2006
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The WAM v4 collision shape loop calls crushModel for each vertex with a one-point input. Each call repeats contact slicing, axis and mean selection, region lookup and weight allocation. PERF-30 reused outer scratch and mesh normals. The separate per-vertex kernel remains. Measured ordinary crush flushes cost 5.2–7.4 ms inclusive on the three controlled hits. Isolate shape work before deciding the scale of the change.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Measure shape and render-mesh work separately and demonstrate lower repeated setup and allocation cost on an impact with heterogeneous vertex softness.
- [ ] #2 Compare vertex coordinates, regional limits, shape swap flags, hull validity and damage through repeated ordinary and spam impacts, splitting and repair.
- [ ] #3 Check multiple original vehicles and a short production impact, recording results and limitations. Skip external data cases cleanly when absent.
<!-- AC:END -->
