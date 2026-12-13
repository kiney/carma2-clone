---
id: TASK-148
title: >-
  [P2] PERF-33: Share hull transforms across CorrectionWorkingSet and
  BodyTrajectoryGuard and deduplicate SAT edge axes
status: done
assignee:
  - codex
created_date: '2026-12-06 23:45'
updated_date: '2026-12-13 17:11'
labels:
  - PERF-33
  - priority-2
  - perf-phase-2
  - topic-performance
  - topic-physics
dependencies: []
references:
  - src/physics/simulation.ts
  - src/physics/correction-working-set.ts
  - src/physics/pair-discovery.ts
  - src/physics/body-broadphase.ts
  - src/physics/pair-guard.ts
  - src/physics/first-order-guard.ts
  - src/physics/continuous-sat.ts
  - tests/pair-guard.test.mjs
  - tests/first-order-guard.test.mjs
  - tests/continuous-sat.test.mjs
  - tests/correction-working-set.test.mjs
  - tests/pair-discovery.test.mjs
  - tests/body-broadphase.test.mjs
priority: high
ordinal: 2002
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Browser-added collision guards, SAT kernels, and per-tick working sets duplicate geometry transforms, rebuild broadphase graphs every tick, and escalate into worst-case spikes during tumbling or multi-car pileups:

1. Duplicate hull transforms and per-tick teardown (simulation.ts, correction-working-set.ts, pair-discovery.ts, body-broadphase.ts):
   - simulation.ts:6506 drops this.correctionWorkingSet right before commit, and BodyTrajectoryGuard.run() (src/physics/pair-guard.ts L764) allocates a brand-new GuardWorkingSet that re-transforms every body hull at t=0 and t=1 all over again.
   - CorrectionWorkingSet.createTick() (src/physics/correction-working-set.ts L499-501) sets this.pairDiscovery = undefined every tick, tearing down RetainedPairDiscovery (src/physics/pair-discovery.ts L54-163) and forcing a full non-incident broadphase rebuild + B Set allocations on every tick start.
   - CorrectionWorkingSet.poseGeometry() (L672-673) computes hullBounds: hulls.map(hullBounds) and then calls hullsBounds(hulls) (re-scanning every vertex a second time instead of unioning the boxes).
   - ExactValues.update() (L107-120) does not short-circuit on mismatch and runs walk() TWICE into a fresh megamorphic array; all moving bodies run full visitor walks on every responseInput/capture call.
   - BodyBroadphase.pairs() (src/physics/body-broadphase.ts L257-302) performs a full O(B) scan even for a 1-body incidentBodies query, rebuilds BOTH static and moving trees on any wake/immovable toggle, and buildTree() (L129-172) runs O(K log^2 K) sort+slice at every level.

2. Un-deduplicated SAT axes and worst-case guard fallback storms (continuous-sat.ts, first-order-guard.ts, pair-guard.ts):
   - translationHullFraction() (src/physics/continuous-sat.ts L32-98) iterates raw aWorldOld.edges x bWorldOld.edges without deduplicating parallel/opposite edge directions: two boxes test 12x12 = 144 cross products instead of 3x3 = 9; two 30-edge hulls test 900 cross products, allocating axis.clone() and 3 tuple arrays per axis.
   - guardFirstOrderHull() (src/physics/first-order-guard.ts L330-465) can burn 512 branch-and-bound intervals (each running O(A^2) linear axis dedup in overlapWindow L252 with 4+ tuple allocations per axis), then discard ALL work on budget overflow and fall back to guardPairTrajectory() (pair-guard.ts L539-642): up to 128 sampled steps + EdgeFeatureIndex sweeps + 5 post-root probes + 18 bisection steps.
   - Unequal caps in BodyTrajectoryGuard.run() (pair-guard.ts L956-1008) run up to Math.max(64, pairs.length * 4) revalidations with newly wrapped prefix() PosePaths (L933) that miss GuardWorkingSet.samples (keyed by PosePath reference at L239).
   - allowance() (pair-guard.ts L374-379) is recomputed inside the nested oldA x oldB loop (H_A * H_B times instead of H_A + H_B).

Scope and constraints:
- Per the 2026-10-13 structural performance policy (AGENTS.md), browser-added collision guards and orchestration are authorized for algorithmic improvement while keeping crash, deformation, anti-tunneling, and joint behavior intact.
- Preserve all existing guard-coupling, pair-guard, adaptive-pair-guard, continuous-sat, and runaway-contact regressions.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 translationHullFraction and overlapWindow test deduplicated hull edge directions without per-axis Vector3/array allocations.
- [x] #2 BodyTrajectoryGuard reuses t=0/t=1 transformed hulls from CorrectionWorkingSet where unchanged, keys sample caches by effective time across prefix() revalidations, and computes per-hull allowance in O(H_A + H_B).
- [x] #3 RetainedPairDiscovery persists across ticks, CorrectionWorkingSet.poseGeometry unions per-hull boxes without re-scanning vertices, and BodyBroadphase avoids static-tree rebuilds on moving-body updates.
- [x] #4 All guard, SAT, broadphase, working-set, and crash regression tests (including npm test and npm run build) pass.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Read src/physics/continuous-sat.ts, first-order-guard.ts, pair-guard.ts, correction-working-set.ts, pair-discovery.ts, and body-broadphase.ts.
2. Deduplicate edge directions and eliminate hot-loop allocations in SAT (src/physics/continuous-sat.ts & first-order-guard.ts):
   - Deduplicate exact edge vectors modulo sign. Keep raw magnitudes for the translation cross cutoff and use unit directions in the first-order window.
   - Replace per-axis axis.clone(), [low, high] tuples, and [al, ah, bl, bh, rate] arrays with scalar local variables and query-local scratch buffers.
   - Replace the O(A^2) linear seenAxes scan in overlapWindow() (first-order-guard.ts:252) with pre-deduplicated local directions + flat Float64Array scratch buffer.
3. Share transformed hull caches & hoist redundant computations in BodyTrajectoryGuard (src/physics/pair-guard.ts & simulation.ts):
   - Carry cached t=0 / t=1 transformed hulls and hull bounds from CorrectionWorkingSet into BodyTrajectoryGuard.run() when the body pose/path matches, instead of throwing them away at simulation.ts:6506.
   - Key GuardWorkingSet.samples by (body, originalBasePath, effectiveTime) instead of wrapper prefix() PosePath reference so revalidation passes reuse sampled hulls!
   - Hoist allowance(a, i) and allowance(b, j) out of the nested hull-pair loop (pair-guard.ts:374-379) to O(H_A + H_B).
   - Select the detailed escape walk early when any nonadmitted OLD depth requires it. Preserve the existing conservative subdivision and fallback limits.
4. Eliminate redundant work in CorrectionWorkingSet, RetainedPairDiscovery, and BodyBroadphase:
   - Persist RetainedPairDiscovery across ticks on the owner. Refresh changed sources on stable rosters and rebuild adjacency on roster edits to preserve duplicate slots and pair order.
   - In CorrectionWorkingSet.poseGeometry() (L672-673), compute overall bounds by unioning the already-computed hullBounds boxes instead of re-scanning all vertices via hullsBounds(hulls).
   - In ExactValues.update() (L107-120), short-circuit or perform single-pass comparison/recording into a reusable array; add scalar fast paths for moving bodies (position/orientation/velocity/omega + revision) where hull structure is sealed.
   - In BodyBroadphase, avoid rebuilding the static tree when only moving bodies change, and avoid scanning all B bodies when querying a small incidentBodies set.
5. Run tests/continuous-sat.test.mjs, tests/first-order-guard.test.mjs, tests/pair-guard.test.mjs, tests/adaptive-pair-guard.test.mjs, tests/guard-coupling.test.mjs, tests/correction-working-set.test.mjs, tests/pair-discovery.test.mjs, tests/body-broadphase.test.mjs, npm test, and npm run build.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
2026-12-11. First physics optimization candidate for sustained tumbling or jammed debris when pair discovery, guard intervals or revalidation dominate. Record these counts and inclusive costs on the same event. Keep fresh final trajectories on velocity, shape or ownership changes. See docs/impact-frame-time-audit.md.

2026-12-13 time-box handoff. Uncommitted partial implementation in the working tree. SAT direction hashing and scalar projections passed 13 translation and 16 first-order tests, including 48 seeded raw-edge oracle comparisons. Axis-aligned boxes reduce 144 cross products to 9. Broadphase and discovery changes passed 32 focused tests, including intervening callers, incident access counts and moving-only roster edits. Roster changes still rebuild adjacency. Pending integration and review: retain discovery on the CorrectionWorkingSet owner across createTick, union per-hull bounds, share only freshly validated commit endpoints, key prefixes by effective time, hoist allowances and check full crash/build/test coverage. The pre-change production Chromium replay completed on SwiftShader at 720x450 (artifacts/replay/perf33-before.json, TIMBER 3.4 s, 1.25 s window, 0.25 s warmup). Local artifacts/perf33-probe.mjs and perf33-before.json provide 15 baseline scenarios including five ticks for the car pairs. No post-change production comparison yet. Returned to backlog at the elapsed time limit.

Resumed integration. Preserve raw SAT magnitudes at the cross-product cutoff and existing guard budgets. Check cached endpoints against actual committed path poses and recertify mutable geometry. Compare original-car scenarios and production replay against the saved baseline.

SAT projections and exact direction hashing, revalidated commit endpoints, prefix time sharing, linear hull allowances, versioned cross-tick adjacency and independent broadphase trees are integrated. The five-tick original-car pair probe reduced commit transforms from 108 to 68 across three pairs. All 15 scenario outputs were byte-identical. An exact half-prefix reused 51 of 51 samples. The production Chromium crash matrix passed four driven collisions, reverse escape, multiple joints, Porker2 split and repair with no console, request or WebGL errors. The full suite is running.

Final verification on 2026-12-13. npm run build passed with the existing bundle-size warning. npm test passed 3,919 with zero failures and one skipped optional Advanced OPTIONS case. The subsequent focused run passed 159 including the added interior-prefix regression. npm run test:crashes recorded 15 cases. The final SwiftShader production TIMBER replay matched all 44 baseline frame signatures. Guard p95 changed from 7.6 to 6.0 ms and its maximum from 8.8 to 10.3 ms. See docs/body-pair-performance.md for limits and playtest focus.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Reused exact correction endpoints and effective-time samples, hoisted hull allowances, deduplicated SAT directions and retained version-checked candidate adjacency. Added focused numerical, mutation and work-count regressions. Independent tree updates preserve ordering and conservative fallback behavior. All acceptance checks passed, including original-car comparisons and the production browser crash matrix. General hardware FPS gains remain unverified.
<!-- SECTION:FINAL_SUMMARY:END -->
