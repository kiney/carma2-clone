---
id: TASK-159
title: '[P3] PERF-43: Avoid redundant WAM damage and repair texture invalidation'
status: backlog
assignee: []
created_date: '2026-12-11 21:15'
labels:
  - PERF-43
  - priority-3
  - topic-performance
  - topic-rendering
  - topic-destruction
dependencies: []
references:
  - src/damage.ts
  - src/wam-repair.ts
  - tests/browser-wam-effects.mjs
documentation:
  - docs/impact-frame-time-audit.md
priority: medium
ordinal: 3003
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
DamageSystem.applyWamTexture clones a replacement for each linked material, disposes prior clones and marks the material dirty even on a mapped-to-mapped swap. Three Texture.copy advances the shared image source version. This is separate from the PERF-30 world tile cache. Actual redundant uploads and hardware impact need measurement. Avoid flattening per-material transforms or changing authored tier draws.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Count source-version changes, material invalidations and actual uploads across repeated tiers, multiple LODs and held repair. Demonstrate that unchanged pixels and compatible shader variants avoid redundant work.
- [ ] #2 Preserve sampler and UV isolation, map-presence transitions, tier and RNG order, repair sounds and safe disposal during replacement or race reload.
- [ ] #3 Record Stock and Advanced before and after results with resource counts and WebGL checks.
<!-- AC:END -->
