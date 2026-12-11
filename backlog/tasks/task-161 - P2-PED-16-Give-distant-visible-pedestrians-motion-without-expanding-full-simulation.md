---
id: TASK-161
title: >-
  [P2] PED-16: Give distant visible pedestrians motion without expanding full
  simulation
status: done
assignee: []
created_date: '2026-12-11 21:45'
updated_date: '2026-12-11 22:06'
labels:
  - PED-16
  - priority-2
  - topic-pedestrians
  - topic-rendering
  - topic-performance
dependencies: []
references:
  - src/pedestrians.ts
  - src/visual-distance.ts
documentation:
  - docs/visual-visibility.md
priority: high
ordinal: 2008
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The TIMBER! player reported frozen pedestrians. In addition to PED-15, the paused scene had 88 dormant actors retained for rendering, including 85 living roots projecting inside the viewport before occlusion. Stock simulation uses a camera box with horizontal half-extent 12 while presentation reaches 48. Last-pose retention makes distant crowds static by design and becomes very visible down long streets.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Show plausible bounded motion for visible distant living pedestrians. Avoid obvious sliding and pose jumps during near and far transitions, and preserve dead or vanished states.
- [x] #2 Keep full physics, hit eligibility, random streams, population and awards independent of far presentation. Verify PED-10 admission and measure CPU, draw calls, frame tails and ordinary FPS on a comparable crowded hardware view.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Use a deterministic, staggered render-only idle for the existing FORM head and upper arm chains. Keep feet and roots fixed, animate around authored joints and fade to the retained pose near admission. Exercise game-time pauses, ownership transitions, matrix caching, animation and RNG isolation. Compare the same hardware views with PED-15 only and with both changes.
<!-- SECTION:PLAN:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Living distant FORM actors have staggered idle gestures with fixed feet and distance fading. No simulation admission or random draws are needed. Human and animal joint tests and the Stock and Advanced keyboard contact cases passed. In a short TIMBER! comparison with 88 dormant actors and 2,152 draw calls, median presentation time was 0.5 ms moving and 0.2 ms held. See docs/visual-visibility.md for frame tails and limitations.
<!-- SECTION:FINAL_SUMMARY:END -->
