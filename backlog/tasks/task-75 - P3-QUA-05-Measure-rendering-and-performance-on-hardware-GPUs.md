---
id: TASK-75
title: '[P3] QUA-05: Measure rendering and performance on hardware GPUs'
status: backlog
assignee: []
created_date: '2026-10-11 15:14'
updated_date: '2026-12-11 21:16'
labels:
  - priority-3
  - QUA-05
  - quality
  - legacy-needs-validation
  - topic-quality
  - topic-performance
dependencies: []
references:
  - tests/browser.mjs
  - docs/c2-physics-re.md
priority: medium
ordinal: 3001
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Original issue ID: **QUA-05**
Numeric priority: **3** (1 is highest)
Original status: **Needs validation**
Category: **Robustness, Testing, and Maintainability**

## Scope and evidence

Add performance and rendering checks on real hardware GPUs. The documented automated Chromium regression environment uses software WebGL; it does not establish GPU/driver coverage.

## Source references

[browser.mjs](../../tests/browser.mjs), [RE notes](../../docs/c2-physics-re.md)
<!-- SECTION:DESCRIPTION:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
2026-12-11. Include first and repeated impacts, glass, sparks, pedestrian fragments, an actual explosion and ordinary driving. Report backend, buffer size, frame distribution and recovery. Keep hardware coverage separate from the SwiftShader evidence in docs/impact-frame-time-audit.md. Each fix still owns its focused validation.
<!-- SECTION:NOTES:END -->
