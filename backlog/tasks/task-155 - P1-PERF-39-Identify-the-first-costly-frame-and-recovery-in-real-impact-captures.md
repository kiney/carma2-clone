---
id: TASK-155
title: >-
  [P1] PERF-39: Identify the first costly frame and recovery in real impact
  captures
status: next
assignee: []
created_date: '2026-12-11 21:15'
labels:
  - PERF-39
  - priority-1
  - topic-performance
  - topic-quality
  - topic-physics
  - topic-rendering
dependencies: []
references:
  - src/bug-capture/runtime.ts
  - tools/read-bug-capture.mjs
  - tools/performance-probe.mjs
  - docs/bug-captures.md
documentation:
  - docs/impact-frame-time-audit.md
priority: high
ordinal: 1003
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The player reports intermittent 1–5 FPS after collisions, destruction or explosions. Existing .c2bug files contain frame and tick times but leave the phase outside steps ambiguous. The general performance probe aggregates method times across frames. Provide a small local report that separates the initiating event, subsequent catch-up and delayed browser callbacks. Start with existing data and add only missing bounded phase/event counters. This is independent of PERF-26 steady crowds and PERF-01 Snow visibility.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 For each slow episode report the first abnormal frame, peak and recovery or truncated end, including adjacent frames. Distinguish RAF timestamp gaps, callback start gaps, wall duration, completed steps, skipped-time deltas, body counts and accepted contacts. Keep old captures readable and mark unavailable fields.
- [ ] #2 Separate physics retries, guards, frame-final damage and smash, population work, render submission and unknown time in new evidence. Correlate actual crash, detached part, explosion and fragment events without counting nested time twice or forcing GPU sync.
- [ ] #3 Synthetic tests distinguish a single long tick, five-tick feedback, a render stall and delayed delivery across pauses, reloads and missing records. The local pre-PHY-25 Junkyard file, if available, identifies tick 1836 before the two five-step frames.
- [ ] #4 Document short serial production checks with an ordinary control and confirmed impact and explosion outlets, recording overhead, backend and frame distribution. Preserve the recorder budget, deterministic physics and private asset boundaries.
<!-- AC:END -->
