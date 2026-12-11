---
id: TASK-156
title: >-
  [P2] PERF-40: Reduce geometry uploads and draw calls during glass and fragment
  bursts
status: backlog
assignee: []
created_date: '2026-12-11 21:15'
updated_date: '2026-12-11 21:36'
labels:
  - PERF-40
  - priority-2
  - topic-performance
  - topic-rendering
  - topic-destruction
dependencies: []
references:
  - src/smash-shards.ts
  - tests/smash-shards.test.mjs
  - docs/c2-shards-re.md
documentation:
  - docs/impact-frame-time-audit.md
priority: high
ordinal: 2003
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
In a production impact the shared fragment pool grew from 3 to 200 active slots. Whole-frame bufferData calls reached 610 and drawArrays rose from 96 to 298. Another impact showed 406 bufferData calls. These counts establish a burst, not its hardware cost. ShardRuntime builds geometry per admitted glass triangle after subdivision and shares slots with other producers. PERF-37 covers a separate 30-mesh shrapnel path. Measure with first-use shaders already prepared and isolate actual shard work before changing representation.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A controlled high-fragment event and a repeated full-pool event report producer-specific admissions, geometry allocations, uploaded buffers, draws and frame cost before and after. Show reduced work on a saturated burst or record a measured reason to defer it.
- [ ] #2 Keep capacity, priority replacement, random chronology, geometry, UVs, group expiry, visibility and independent movement intact across glass, pedestrian and ghost owners.
- [ ] #3 Validate actual Stock and Advanced smash and repair in Chromium, including reload and resource reclamation. Document the backend and separate cold program costs.
<!-- AC:END -->
