---
id: TASK-154
title: >-
  [P1] PERF-38: Remove first-hit shader stalls for sparks, shrapnel and
  pedestrian fragments
status: next
assignee: []
created_date: '2026-12-11 21:15'
labels:
  - PERF-38
  - priority-1
  - topic-performance
  - topic-rendering
  - topic-destruction
  - topic-pedestrians
dependencies: []
references:
  - src/main.ts
  - src/sparks.ts
  - src/shrapnel-materials.ts
  - src/ped-blood.ts
  - tests/browser-crash-matrix.mjs
documentation:
  - docs/impact-frame-time-audit.md
priority: high
ordinal: 1001
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
First visible effects stall production Chromium on 78ee672. Two Stock Eagle3 impacts on Nice Beaver spent 107.1 and 86.1 ms in WebGL program and shader log queries alone on SwiftShader. The fresh programs matched visible vertex-coloured spark lines and untextured Phong car shrapnel. A separate earlier pedestrian fragment used an untextured basic mesh and stalled independently. PERF-30 prepared smoke and explosions only. Confirm the variants on hardware, eliminate this first-use work during play and account for any increase in race loading time. This addresses an observed hitch. Sustained hardware drops remain separately tracked.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A short cold production crash and pedestrian hit show the expected visible effects with zero first-use program links or synchronous shader-log queries for the three observed variants during play. Keep shader error reporting enabled.
- [ ] #2 Compare first and subsequent events on the same backend. Report load time, frame tails, program counts and real hardware results separately from software WebGL in the audit.
- [ ] #3 Preserve effect counts, colours, random draws, original damage and repair. Exercise Stock, Advanced and a race reload with no retained extra resources, console errors or WebGL failures.
<!-- AC:END -->
