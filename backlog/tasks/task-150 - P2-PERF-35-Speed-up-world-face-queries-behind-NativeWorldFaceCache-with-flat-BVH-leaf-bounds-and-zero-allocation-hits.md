---
id: TASK-150
title: >-
  [P2] PERF-35: Speed up world-face queries behind NativeWorldFaceCache with
  flat BVH leaf bounds and zero-allocation hits
status: backlog
assignee: []
created_date: '2026-12-06 23:46'
updated_date: '2026-12-11 22:42'
labels:
  - PERF-35
  - priority-2
  - perf-phase-2
  - topic-performance
  - topic-physics
dependencies: []
references:
  - src/physics/world-face-cache.ts
  - src/world-face-index.ts
  - src/world.ts
  - tests/world-face-cache.test.mjs
  - tests/world-local-faces.test.mjs
  - tests/water-face-cache.test.mjs
priority: high
ordinal: 2004
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
In crowded scenes (~30-55 active bodies), the shared 300-face NativeWorldFaceCache (C2 HW 0x4c1e10..0x4c234d) overflows and wraps multiple times per tick. Every cache hit and every cache miss currently incurs avoidable allocation and lookup overhead:

1. Per-hit and per-miss allocations in src/physics/world-face-cache.ts:
   - Even on a CACHE HIT, get() (L129-182) allocates state.inverse.clone(), bounds.clone(), temporary arrays [box.min, box.max], and returns this.faces.slice(state.start, state.end) (L96).
   - On a CACHE MISS (frequent when 300 slots wrap across ~55 bodies), get() allocates 6+ Matrix4 clones, 3+ Box3 clones, and performs 2 matrix inversions (L169-181). On ring wrap (L192-196), collect() runs twice as required by native ACT callback semantics.

2. Per-triangle WeakMap lookups and redundant per-axis math in src/world-face-index.ts:
   - Inside every visited BVH leaf in OrderedWorldFaceIndex.query() (L241-245), every single triangle performs faceBounds.get(rows[index])! (a WeakMap hash lookup per face).
   - intersects() (L141-156) computes 4 Math.abs, Math.max, and epsilon scaling per axis on every BVH node and leaf check even though face bounds were already padded in makeFaceBounds().
   - Every cell query allocates queryBounds, matches[], a visit closure, and matches.map(...).

3. Per-query Set/string/Vector3 churn in src/world.ts:
   - queryFaceCandidates() (L1981-2043) allocates a new Set, "${x},${z}" cell key strings, [...result] array spread, and 6 Box3/Vector3 objects per dynamic world collider on every query.
   - nativeSurface() (L1840-1916) allocates 4 Vector3s + candidates[] + Surface wrapper per emitted face.
   - collectFaces() (L1363-1477) allocates provider closures and a visited Map per call.

Scope and constraints:
- MUST preserve NativeWorldFaceCache capacity = 300, rawSlot(index) semantics, epoch invalidation, exact Float32 box math, and double ACT-pull / StopGroovidelic callback order on ring wrap (verified against C2 HW 0x4c1e10..0x4c234d).
- MUST preserve OrderedWorldFaceIndex exact face ordering and conservative intersection recall (never drop a face within floating-point tolerance).
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 NativeWorldFaceCache.get eliminates per-hit Matrix4/Box3 clones and reduces per-miss allocations while preserving capacity = 300, rawSlot, Float32 bounds math, and wrap callback semantics.
- [ ] #2 OrderedWorldFaceIndex stores flat Float64Array face/node bounds with iterative traversal and zero per-triangle WeakMap lookups, matching previous face ordering and recall identically.
- [ ] #3 WorldCollision.queryFaceCandidates uses numeric grid keys without string formatting, and static nativeSurface emissions reuse cached face vectors/wrappers.
- [ ] #4 All world-face-cache, world-local-faces, water-face-cache, world, and collector tests, plus npm test and npm run build pass.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Read src/physics/world-face-cache.ts, src/world-face-index.ts, src/world.ts (queryFaceCandidates L1981-2043, nativeSurface L1840-1916, collectFaces L1363-1477), and tests/world-face-cache.test.mjs + tests/world-local-faces.test.mjs.
2. Make NativeWorldFaceCache.get() hit and miss paths scratch-allocated (src/physics/world-face-cache.ts):
   - Replace state.inverse.clone(), input.matrix.clone(), delta.clone(), squared/cubed Matrix4 clones, and temporary Box3 clones with module-level scratch Matrix4 and Box3 instances (ensuring state.bounds, state.inverse, and the Matrix4/Box3 passed to collect() do not alias mutated scratch objects if collect stores them — verify all callers of collect!).
   - Replace [box.min, box.max] tuple allocations in transformBounds() with scalar loops over min/max components.
   - Where callers only read returned faces immediately without mutating, avoid unnecessary intermediate slices or reuse output buffers safely while keeping public read() returning an array.
3. Flatten leaf bounds and remove per-query closures in OrderedWorldFaceIndex (src/world-face-index.ts):
   - Store padded face bounds in flat Float64Array (6 floats per face: minX, minY, minZ, maxX, maxY, maxZ) indexed by face slot instead of a WeakMap<Surface, Bounds> lookup per triangle.
   - Pre-pad node and leaf bounds during index build so intersects() becomes 6 plain float comparisons without per-test Math.abs/Math.max epsilon math (keep a fast-path check for large-coordinate queries if needed so conservative recall is identical).
   - Replace recursive visit closure with an iterative stack traversal reusing a pre-allocated Int32Array stack.
4. Reduce allocation churn in src/world.ts (queryFaceCandidates, nativeSurface, collectFaces):
   - Replace string "${x},${z}" grid cell keys with integer numeric keys (e.g., (cx + 32768) * 65536 + (cz + 32768)) and use a stamp/epoch array or reusable Set for deduplicating visited surfaces across cells.
   - Cache static Surface wrapper objects (or their static Vector3 a/b/c/normal fields) on the underlying static face record instead of allocating 4 new Vector3s + Surface wrapper on every nativeSurface() emission.
5. Run tests/world-face-cache.test.mjs, tests/world-local-faces.test.mjs, tests/water-face-cache.test.mjs, tests/world.test.mjs, tests/wld-native-collector.test.mjs, npm test, and npm run build.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
2026-12-11. Select for measured cache misses, repeat world queries or expensive ordered face traversal under ordinary motion. A runaway body saturating the 300-face prefix needs PERF-24 event analysis first. Preserve callback ordering, wrap and precision.

PERF-41 sampled the reconstructed TIMBER grid frame 129 on 2026-12-11. The native find-faces path through actor and model picking was expensive. Check which provider actually serves this scene before assuming the flat BVH is the bottleneck. Isolate ordinary query costs from extreme pedestrian bone motion and angular trajectory checks tracked by PED-18. See docs/local-response-performance.md.
<!-- SECTION:NOTES:END -->
