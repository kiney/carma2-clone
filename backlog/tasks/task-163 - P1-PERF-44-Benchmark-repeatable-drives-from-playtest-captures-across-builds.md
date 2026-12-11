---
id: TASK-163
title: '[P1] PERF-44: Benchmark repeatable drives from playtest captures across builds'
status: done
assignee:
  - codex
created_date: '2026-12-11 22:17'
updated_date: '2026-12-11 22:28'
labels:
  - priority-1
  - PERF-44
  - topic-performance
dependencies: []
documentation:
  - docs/replay-benchmark.md
priority: high
ordinal: 1005
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Reproduce bounded sections of captured driving in the real renderer and simulation. Separate repeatability across runs from reconstruction fidelity to a historic drive. RAC-09 remains the separate gameplay replay feature.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Run deterministic workloads from local c2bug data with the recorded race, input and timing, including a late window of the TIMBER! capture.
- [x] #2 Compare matching runs across builds, check simulation divergence and report measured frame distribution, costs, GPU and resolution separately from the original capture.
- [x] #3 Document usage and limits, add asset-free tests and verify repeatability with short serial production Chromium samples.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Decode and validate a bounded drive schedule, use controlled game time and race initialization in an isolated Chromium page, and record independent real timings plus state fingerprints. Reject incompatible comparisons and test against TIMBER!.
<!-- SECTION:PLAN:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added npm run benchmark:replay for local .c2bug windows. Restore matching active car poses and velocities, replay recorded controls, timing and catch-up decisions, and compare state signatures before reporting performance deltas. The full TIMBER! schedule validated offline. Two short production windows each matched in two independent hardware runs. The grid stress case produced an additional explosion and a 522 ms peak, documented separately from the original recording and linked to PERF-41. Production build, 60 focused tests and normal Chromium capture download passed.
<!-- SECTION:FINAL_SUMMARY:END -->
