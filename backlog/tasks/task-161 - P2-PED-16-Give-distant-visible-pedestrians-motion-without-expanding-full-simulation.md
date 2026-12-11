---
id: TASK-161
title: >-
  [P2] PED-16: Give distant visible pedestrians motion without expanding full
  simulation
status: backlog
assignee: []
created_date: '2026-12-11 21:45'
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
- [ ] #1 Show plausible bounded motion for visible distant living pedestrians. Avoid obvious sliding and pose jumps during near and far transitions, and preserve dead or vanished states.
- [ ] #2 Keep full physics, hit eligibility, random streams, population and awards independent of far presentation. Verify PED-10 admission and measure CPU, draw calls, frame tails and ordinary FPS on a comparable crowded hardware view.
<!-- AC:END -->
