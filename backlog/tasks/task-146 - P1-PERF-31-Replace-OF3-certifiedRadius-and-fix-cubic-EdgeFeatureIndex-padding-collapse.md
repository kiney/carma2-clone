---
id: TASK-146
title: >-
  [P1] PERF-31: Replace O(F^3) certifiedRadius and fix cubic EdgeFeatureIndex
  padding collapse
status: done
assignee: []
created_date: '2026-12-06 23:45'
updated_date: '2026-12-07 00:28'
labels:
  - PERF-31
  - priority-1
  - perf-phase-1
  - topic-performance
  - topic-physics
dependencies: []
references:
  - src/physics/world-face-envelope.ts
  - src/physics/edge-feature-index.ts
  - tests/world-face-envelope.test.mjs
  - tests/edge-feature-index.test.mjs
  - tests/world-local-faces.test.mjs
priority: high
ordinal: 1205
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Two geometric envelope/indexing routines cause acute CPU spikes during car deformation, chassis splits, part detachments, and fast collisions:

1. O(F^3) plane-triple search + BigInt DataView rounding in src/physics/world-face-envelope.ts:
   - certifiedRadius() (L45-169) runs a triple nested loop over all C(F, 3) face triples (L79-112) with 3 Vector3.clone() cross products per triple and a 6-way axis/sign loop. For F=24 faces that is 12,144 checks; for F=40 faces it is 59,280 checks.
   - Results are cached in WeakMap<CollisionHull, ...> (L6). Every car crush, chassis split, or detached part creates a fresh CollisionHull that misses the cache and triggers O(F^3) right inside the crash tick. Even on cache hits, L49-60 scans all 4F scalars via Object.is.
   - Additionally, worldFaceSweepEnvelope() (L175+) executes BigInt DataView rounding (upward/downward via getBigUint64/setBigUint64) ~10-15 times per hull per step plus 6+ .toArray()/spread allocations and recomputes hullBounds(old), hullBounds(next), and longestEdge across all edges on every call.

2. Cubic extent^3 padding collapses BVH pruning & unsealed hulls rebuild per call in src/physics/edge-feature-index.ts:
   - EdgeFeatureIndex.query() (L186) computes: padding = 1e-6 * extent * extent * extent + 1e-10 * magnitude.
   - Because padding scales cubically with combined local-space extent, at extent = 100 padding is 1.0 unit and at extent = 200 padding is 8.0 units (larger than an entire car), making every BVH node intersect and degrading edge sweeps to O(E_A * E_B) full scans during fast motion.
   - getHullEdgeFeatureIndex() (L226-239) only caches deeply frozen hulls (checking Object.isFrozen on hull, vertices, every vertex, edges, every edge). Unsealed/mutable hulls rebuild an O(E log^2 E) BVH (sorting and slicing at every tree level, L78-83) on every call.
   - EdgeFeatureIndex.query() also allocates a query object, 4 closures (finish, fallback, intersects, visit), and a sorted result array on every single edge of hull A.

Scope and constraints:
- worldFaceSweepEnvelope must remain strictly conservative (never miss a static world face that sweepHullTriangle could hit). If a hull is malformed or unbounded, returning null falls back cleanly to the legacy broad query.
- EdgeFeatureIndex.query must remain strictly conservative for all roots accepted by the existing edge-edge solver (see comments at L178-183 and tests/edge-feature-index.test.mjs).
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 worldFaceSweepEnvelope no longer runs O(F^3) triple loops with Vector3 clones on newly deformed/split car hulls and no longer uses BigInt DataView allocations in the per-step hot path, while remaining strictly conservative.
- [x] #2 EdgeFeatureIndex.query eliminates per-edge closure allocations and prevents BVH pruning collapse at moderate/large extents while preserving 100% recall on all edge-feature-index and collision tests.
- [x] #3 tests/world-face-envelope.test.mjs, tests/edge-feature-index.test.mjs, tests/world-local-faces.test.mjs, full npm test, and npm run build pass without regressions.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Read src/physics/world-face-envelope.ts, src/physics/edge-feature-index.ts, tests/world-face-envelope.test.mjs, tests/edge-feature-index.test.mjs, and tests/world-local-faces.test.mjs to confirm all mathematical invariants and exact test expectations.
2. Replace O(F^3) certifiedRadius() and heavy BigInt/array churn in src/physics/world-face-envelope.ts:
   - Check why certifiedRadius() computes a dual plane-volume radius instead of a vertex-based radius (hint: check tests/world-face-envelope.test.mjs for planes-only or unclosed hulls).
   - If vertices define a closed convex hull matching the face planes, compute a fast O(V + F) conservative radius (verify vertices satisfy face planes or use fast 6-axis support/LP search instead of brute-force C(F, 3) triples, or keep triple search only as a rare fallback when vertices are absent/inconsistent). If dual certificates are still needed for planes-only inputs, eliminate Vector3.clone() inside the triple loop using scalar math and cache by immutable hull revision without re-scanning 4F scalars on frozen hulls.
   - Replace BigInt DataView upward()/downward() rounding with fast IEEE-754 scalar conservative bounds (e.g., val * (1 + 2 * Number.EPSILON) + Number.MIN_VALUE or Math.abs(val) * 1e-14) and eliminate .toArray()/spread allocations.
   - Cache longestEdge per immutable hull instead of scanning all edges on every call.
3. Fix EdgeFeatureIndex padding collapse, allocations, and caching (src/physics/edge-feature-index.ts):
   - Analyze why L186 used extent^3 and verify against tests/edge-feature-index.test.mjs; replace excessive cubic growth with a tighter verified bound (or cap/scale by actual per-edge displacement and segment length rather than global scene extent cubed) so BVH pruning stays effective at large coordinates/speeds while every test in edge-feature-index.test.mjs passes.
   - Eliminate per-query closure allocations (make visit/intersects iterative using a small reusable integer stack on the instance or helper function).
   - Avoid O(E log^2 E) slice+sort at every BVH build level (in-place nth-element/partition or sort in place on subranges).
   - Allow caching EdgeFeatureIndex for sealed/versioned hulls without re-checking Object.isFrozen on every vertex/edge every call.
4. Run tests/world-face-envelope.test.mjs, tests/edge-feature-index.test.mjs, tests/world-local-faces.test.mjs, tests/moving-edge-kernel.test.mjs, npm test, and npm run build.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Bounded active-set proposals and independent interval verification replace face-triple enumeration. The old endpoint box diagonal bounds recovery edge lengths; immutable edge topology shares its validation across transforms. Edge indices use a motion-derived allowance, iterative traversal and mutation-aware caches. Six original and deformed hull certificates passed across three cars. In the 80-edge fixture, 5 edges were visited and one candidate retained. The isolated full run passed 3812 tests with one skip; the combined checkout also passed the four-car Chromium crash matrix and production build. One separate combined run timed out during Vite HMR teardown. The Advanced crash fixture uses Carrier2 because the Carrier mission has no physical rival.
<!-- SECTION:NOTES:END -->
