---
id: TASK-155
title: >-
  [P1] PERF-39: Identify the first costly frame and recovery in real impact
  captures
status: done
assignee: []
created_date: '2026-12-11 21:15'
updated_date: '2026-12-11 21:36'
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
- [x] #1 For each slow episode report the first abnormal frame, peak and recovery or truncated end, including adjacent frames. Distinguish RAF timestamp gaps, callback start gaps, wall duration, completed steps, skipped-time deltas, body counts and accepted contacts. Keep old captures readable and mark unavailable fields.
- [x] #2 Separate physics retries, guards, frame-final damage and smash, population work, render submission and unknown time in new evidence. Correlate actual crash, detached part, explosion and fragment events without counting nested time twice or forcing GPU sync.
- [x] #3 Synthetic tests distinguish a single long tick, five-tick feedback, a render stall and delayed delivery across pauses, reloads and missing records. The local pre-PHY-25 Junkyard file, if available, identifies tick 1836 before the two five-step frames.
- [x] #4 Document short serial production checks with an ordinary control and confirmed impact and explosion outlets, recording overhead, backend and frame distribution. Preserve the recorder budget, deterministic physics and private asset boundaries.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Append bounded per-frame timings and outlet counters to the existing schema, preserving legacy fields. Correlate ordered ticks and frames offline with explicit discontinuities. Validate artificial traces and the pre-fix Junkyard capture, then use short production checks for controls, impacts, actual explosion admissions and overhead.
<!-- SECTION:PLAN:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added bounded frame timings and event counters and a --stalls report for old and new captures. Verified historical tick 1836, Chromium downloads, two controls, ordinary and severe impacts and a repeat showing recovery. The full suite passed with one missing original OPTIONS fixture. All 53 focused tests passed after final CLI adjustments. The repeat reached 242.5 ms with 169.2 ms of collision response and 43.3 ms of guards. PERF-41 and PERF-33 now precede fragment rendering. See docs/bug-captures.md.
<!-- SECTION:FINAL_SUMMARY:END -->
