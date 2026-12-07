---
id: TASK-145
title: >-
  [P1] PERF-30: Eliminate crush/repair normal-hashing, double world-smash
  rebuilds, and shader needsUpdate stutter
status: done
assignee: []
created_date: '2026-12-06 23:45'
updated_date: '2026-12-07 00:21'
labels:
  - PERF-30
  - priority-1
  - perf-phase-1
  - topic-performance
  - topic-rendering
  - topic-destruction
dependencies: []
references:
  - src/render-geometry.ts
  - src/damage.ts
  - src/world-destruction.ts
  - src/world.ts
  - src/explosion.ts
  - src/smoke.ts
  - tests/render-geometry.test.mjs
  - tests/damage.test.mjs
  - tests/world-destruction.test.mjs
  - tests/smash-invalidation.test.mjs
  - tests/explosion.test.mjs
  - tests/smoke.test.mjs
priority: high
ordinal: 1204
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Multiple event-triggered spikes happen during crashes, progressive repairs, world smashes, and explosions/flames:

1. String-keyed normal recomputation on every crush/bend/repair tick (src/render-geometry.ts & src/damage.ts):
   - updateModelNormals() (src/render-geometry.ts L109-173) allocates faceNormals (F cloned Vector3s), a Map<string, number[]> keyed by formatted "x,y,z" coordinate strings, and calls positionKey() twice per corner (6F string allocations per mesh).
   - applyModelCrush() (src/damage.ts L2205-2297) runs updateModelNormals() across ALL LODs of every part AND runs it a second time on the same mesh when plastic.movedVertices calls writePartVertices() (L2284-2287).
   - During progressive repair, repairModelCoordinates() (L2487-2516) and repairStructuralBend() (L1700-1726) call refreshGeometry() -> updateModelNormals() on every moving part and LOD on EVERY physics tick, and finishPrincipalModelRepair() (L2557-2561) sets material.needsUpdate = true unconditionally on every repair tick even when unchanged.
   - crushShapes() (L2440-2485) invokes crushModel() one vertex at a time allocating Float64Array, Vector3.clone(), Uint16Array.of(), and tuples per vertex.

2. Double geometry rebuild, texture upload leak, and full scene-traverse invalidation on world smash (src/world-destruction.ts & src/world.ts):
   - On a new tile smash, texture() calls this.rewrite(mesh, data) (L1395) and commitTexture() calls this.rewrite(mesh, data) a SECOND time (L1649). Each writeFaces() (L468-537) allocates a fresh BufferGeometry + Float32BufferAttributes (full VBO upload) and runs refreshSourceEdgeFlags() (L407-453) with string-formatted edge keys over all faces.
   - commitTexture() (L1629-1637) executes texture.clone(); map.needsUpdate = true; material.needsUpdate = true; on every smashed tile without sharing damage pixelmap textures or disposing superseded tier textures (GPU upload spike + VRAM leak).
   - Adding decal overlays as children (world-destruction.ts:1387) causes WorldCollision.invalidateActors() (src/world.ts L565-604) to see staticChildren change -> orderChanged = true -> full this.sourceRoot.traverse(), plus cell.splice() O(N) shifts and O(F^2) faces.findIndex() in syncNativeGeometry() (L1554-1567).

3. WebGL shader recompilation & material.needsUpdate thrashing in explosions and smoke (src/explosion.ts & src/smoke.ts):
   - ExplosionRuntime.spawn() (src/explosion.ts L277-308) allocates a fresh mapless SpriteMaterial per sprite and rebuilds new Map([...textures].map(...)) INSIDE the per-sprite loop (L298-305). Assigning material.map = texture; material.needsUpdate = true; in update() (L333-337) triggers a null->Texture #define USE_MAP shader compile on first spawn and redundant Three.js initMaterial() on every animation frame.
   - SmokeSystem (src/smoke.ts L265-318, L692-695, L872-875, L934-937) initializes 65 materials without a map and sets material.needsUpdate = true on every flame frame advance (up to 30 flames).

Scope and constraints:
- Preserve exact visual appearance of BRender smoothing groups across UV seams (same normals as exact XYZ adjacency), WAM textures, world smash progression, replacement models, explosions, and smoke/flames.
- Preserve WorldCollision face ordering and native edge-flag semantics.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 updateModelNormals computes identical smooth normals without string-keyed Maps or per-face Vector3 clones; applyModelCrush no longer runs updateModelNormals twice on the same mesh; finishPrincipalModelRepair does not set material.needsUpdate unconditionally every tick.
- [x] #2 World smash runs rewrite() at most once per tile transition, avoids leaking un-disposed Textures on tier upgrades, avoids O(F^2) findIndex in syncNativeGeometry, and decal overlays do not trigger full sourceRoot.traverse() in WorldCollision.invalidateActors.
- [x] #3 Explosion and Smoke systems pre-bind a texture map (no null->Texture shader compile mid-play), pool/reuse materials without per-sprite Map rebuilds, and do not set material.needsUpdate = true on routine texture-frame swaps.
- [x] #4 Existing render-geometry, damage, world-destruction, smash-invalidation, explosion, and smoke tests, plus new regression tests, full npm test, and npm run build pass.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Optimize updateModelNormals() and DamageSystem crush/repair (src/render-geometry.ts, src/damage.ts):
   - Precompute a reusable smoothing-adjacency table per BufferGeometry on first load/build (mapping each render corner or unique XYZ weld group to flat Int32Array face-index lists) so updateModelNormals() does zero string formatting and zero Map allocations. Note: if a crush moves a vertex, vertices that shared exact XYZ in the source mesh move together via sourceVertexIndices; verify whether exact-XYZ groups are invariant across crush/repair or if a numeric bucket/hash fallback is needed only when UV-seam vertices diverge. Reuse scratch Float32Array/Vector3s for face normals.
   - In DamageSystem.applyModelCrush(), eliminate the duplicate refreshGeometry() call when writePartVertices() runs on the same mesh; skip updating non-visible LODs immediately (mark them dirty and update lazily when displayed, or batch once per crush flush).
   - In finishPrincipalModelRepair() (L2557-2561), only set material.needsUpdate = true when a material property affecting shader defines actually changed (not on every repair tick).
   - Hoist scratch buffers outside the per-vertex loop in crushShapes() (L2440-2485).
2. Fix double rewrite, texture leaks, and invalidation cascade on world smash (src/world-destruction.ts, src/world.ts):
   - Consolidate the double this.rewrite(mesh, data) between texture() (L1395) and commitTexture() (L1649) into a single rewrite per smash.
   - Share/cache cloned damage textures by (sourceTexture, pixelmap/tier) or reuse existing Texture instances without redundant map.needsUpdate = true; dispose superseded cloned textures when a tile advances tiers.
   - Ensure decal overlays do not pollute static collision child tracking in WorldCollision.invalidateActors() so smashing a tile does not trigger orderChanged = true -> full this.sourceRoot.traverse().
   - In syncNativeGeometry() (src/world.ts L1554-1567), replace the O(F^2) faces.findIndex() loop with a Map/index lookup.
3. Eliminate shader compilation stutter and material.needsUpdate thrashing (src/explosion.ts, src/smoke.ts):
   - Move the texture lookup Map construction outside the per-sprite loop in ExplosionRuntime.spawn() (L298-305).
   - Pool Explosion SpriteMaterials and initialize both Explosion and Smoke materials with a shared 1x1 transparent placeholder DataTexture as initial map so #define USE_MAP is compiled once up front.
   - Remove material.needsUpdate = true when merely swapping material.map from one Texture to another Texture (Three.js rebinds the uniform without recompiling/revalidating the material).
4. Run tests/render-geometry.test.mjs, tests/damage.test.mjs, tests/world-destruction.test.mjs, tests/smash-invalidation.test.mjs, tests/explosion.test.mjs, tests/smoke.test.mjs, npm test, and npm run build.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Reused exact live-XYZ smoothing storage across crush and repair. Published a single topology per new world tile and updated tier metadata in place. Shared damage maps by source and sampler, retained collision face order, and excluded decals from static hierarchy invalidation. Precompiled mapped smoke/explosion shaders during race load and pooled sprites. All 23 Stock Eagle3 DAT meshes matched original Float32 normals. Full suite passed (3807 passed, one skipped), build passed, and texture lifecycle tests passed after the final pixel refresh adjustment. Chromium verified a W-driven WAM crash and animated repair, plus four Stock/Advanced world-effect cases without console, request or WebGL errors.
<!-- SECTION:NOTES:END -->
