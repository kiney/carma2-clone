---
id: TASK-152
title: >-
  [P3] PERF-37: Reduce steady-state render CPU via dirty-tracked
  NonCarRenderBatch, single matrix pass, cached HUD/minimap, and particle
  batching
status: backlog
assignee: []
created_date: '2026-12-06 23:47'
updated_date: '2026-12-11 21:16'
labels:
  - PERF-37
  - priority-3
  - perf-phase-3
  - topic-performance
  - topic-rendering
  - topic-ui
dependencies: []
references:
  - src/noncar-render.ts
  - src/render-pose.ts
  - src/render-matrices.ts
  - src/main.ts
  - src/sparks.ts
  - src/skidmarks.ts
  - src/shrapnel.ts
  - src/smoke.ts
  - tests/noncar-render.test.mjs
  - tests/render-pose.test.mjs
  - tests/render-matrices.test.mjs
  - tests/sparks.test.mjs
  - tests/skidmarks.test.mjs
  - tests/shrapnel.test.mjs
  - tests/smoke.test.mjs
priority: medium
ordinal: 3002
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Even on calm frames, several per-frame CPU routines in rendering, HUD/2D canvas, and particle/effect systems burn unnecessary main-thread time and draw calls on every RAF:

1. Per-frame deep validation & unculled instanced meshes in src/noncar-render.ts:
   - NonCarRenderBatch.update() (L513-558), called every RAF from main.ts:4510, clears 4 maps/sets and walks EVERY sleeping noncar body, its ancestors, and all descendant nodes comparing ordinaryMatrixUpdates, children arrays, TRS vectors, 16-element matrix & matrixWorld, material arrays, and sameGeometry() (for..in over geometry.attributes + versions + groups, L189-219).
   - Every InstancedMesh sets frustumCulled = false (L292), submitting all sleeping noncar batches even when completely off-screen.

2. Triple subtree updateMatrixWorld(true) per moving body (src/render-pose.ts & src/render-matrices.ts):
   - RenderPoses.apply() (L84-145) updates parent world matrix, inverts it, and calls actor.updateMatrixWorld(true) (L143).
   - prepareSceneMatrices() (src/render-matrices.ts L36-82) traverses the scene and calls object.updateMatrixWorld(true) a SECOND time on non-dormant branches (including static worldRenderBatch meshes).
   - RenderPoses.restore() (L178-189) calls actor.updateMatrixWorld(true) a THIRD time (L186).
   - Also RenderPoses.capture() (L47-61) spreads 6 body arrays and constructs new Set(bodies) every tick; apply() clones position/orientation/matrix into this.restored every frame.
   - renderScenePasses() (src/render-matrices.ts L86-105) runs Three.js projectObject over the entire scene graph during the sky pass just to filter out non-layer-1 objects.

3. Full-viewport 2D canvas clear, uncached minimap redraw, and uncached DOM writes every RAF (src/main.ts):
   - feedbackContext.clearRect(0, 0, feedbackCanvas.width, feedbackCanvas.height) (L4462) clears a full-screen 2D canvas every RAF even when no wasted feedback is active.
   - drawMap() (L3708-3780) calls getElementById("map").getContext("2d"), recomputes minX/maxX/minZ/maxZ via .map() + Math.min(...xs) over all pathNodes, redraws every track.pathEdges segment, allocates new Vector3 per checkpoint vertex (L3740), and allocates [x, y] arrays per projected point every frame.
   - ~13 document.getElementById() calls and unconditional .textContent/.title/classList.toggle writes every frame (L4404-4461), plus rivals.map()/rivals.filter() (L4425-4430).

4. Unbatched particle/skid draw calls and per-frame lookups (src/sparks.ts, skidmarks.ts, shrapnel.ts, smoke.ts):
   - SparkSystem (src/sparks.ts L124-152, L285-355): 32 separate THREE.Line + BufferGeometry objects (up to 32 draw calls + 32 tiny VBO uploads/frame).
   - SkidMarkSystem (src/skidmarks.ts L132-163, L402-408): 100 separate 4-vertex THREE.Mesh quads (up to 100 draw calls; update() flags matrixWorldNeedsUpdate = true on all visible marks every frame).
   - ShrapnelSystem (src/shrapnel.ts L147-172, L267-311): 30 separate meshes; shrapnelRotation() allocates 2 Matrix4 + Vector3 per active fragment/frame.
   - SmokeSystem.vertex() fallback (src/smoke.ts L620-644) traverses source.actor, runs linear Uint32Array.indexOf(source.vertex) over face-expanded vertices, and clones/inverts matrixWorld every frame per active smoke column.

Scope and constraints:
- Preserve exact visual output of noncars, sky pass, chase/cockpit/overhead cameras, HUD, minimap, sparks, skidmarks, shrapnel, and smoke.
- Preserve RenderPoses committed-pose restoration semantics (queries outside the draw pass must continue to see committed physics poses, never interpolated render poses).
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 NonCarRenderBatch skips deep per-frame subtree/attribute re-validation of unchanged sleeping noncars and enables frustum culling using valid instanced bounding spheres.
- [ ] #2 RenderPoses/prepareSceneMatrices eliminates redundant triple updateMatrixWorld(true) passes and per-frame restore allocations, and sky rendering does not traverse the full main scene graph.
- [ ] #3 HUD writes are cached/diffed, feedbackCanvas skips clearRect when clean and inactive, and drawMap blits a cached static track offscreen canvas instead of redrawing all path edges and recomputing bounds every RAF.
- [ ] #4 Sparks render in 1 LineSegments draw call, skidmarks batch per material, Shrapnel/Smoke eliminate per-frame matrix/indexOf churn, and all unit/browser tests plus npm run build pass.
- [ ] #5 On high-refresh callbacks without a game frame, skip unchanged HUD, minimap, feedback canvas and NONCAR validation work. Preserve camera changes, pause/debug edits, asynchronous scene mutations and rendering. Test both a skipped callback and a real update.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Optimize NonCarRenderBatch (src/noncar-render.ts):
   - Track batch eligibility via explicit dirty/revision flags (only re-check bodies when woken/slept/smashed/groove-modified or when world transform revision changes) instead of deep-walking every sleeping noncar subtree and 16 matrix elements every RAF.
   - Compute and update accurate boundingSphere / boundingBox on each InstancedMesh when its instance matrices change, then re-enable frustumCulled = true.
2. Consolidate matrix updates and sky pass (src/render-pose.ts, src/render-matrices.ts, src/main.ts):
   - Avoid calling updateMatrixWorld(true) three times per moving body: reuse scratch/pooled restore entries in RenderPoses (no per-frame Vector3/Quaternion/Matrix4 clones), skip redundant second updateMatrixWorld(true) in prepareSceneMatrices() for branches already updated by RenderPoses.apply(), and avoid traversing static worldRenderBatch meshes when unchanged.
   - Render sky from a dedicated lightweight skyScene (containing only the sky dome) instead of running projectObject across the entire track scene graph with skyCamera.
3. Cache HUD DOM references, feedbackCanvas state, and static minimap layer (src/main.ts):
   - Cache HUD DOM element references and last written strings at init; write textContent/title/classList only when the value actually changed.
   - Track whether feedbackCanvas was drawn on the previous frame; skip clearRect() whenever wasted feedback is inactive and the canvas is already clean.
   - Pre-render static track pathEdges and bounds onto an offscreen canvas once per loadRace(); in drawMap(), blit the offscreen canvas with drawImage() and only draw dynamic car/checkpoint/pedestrian markers using scalar math (no .map(), Math.min(...), or Vector3 allocations).
4. Batch particles and eliminate per-frame lookups (src/sparks.ts, src/skidmarks.ts, src/shrapnel.ts, src/smoke.ts):
   - Merge SparkSystem into a single THREE.LineSegments with one pre-allocated Float32Array position/color buffer (1 draw call instead of up to 32).
   - Merge SkidMarkSystem quads grouped by material into shared dynamic BufferGeometry / InstancedMesh batches (cutting up to 100 draw calls down to 1 per skid material) and avoid marking unchanged matrices dirty every frame.
   - Hoist scratch Matrix4/Vector3 in ShrapnelSystem.shrapnelRotation().
   - Cache the resolved render vertex index in SmokeSystem.vertex() per (geometry, source.vertex) instead of running actor.traverse() + Uint32Array.indexOf() every frame.
5. Run tests/noncar-render.test.mjs, tests/render-pose.test.mjs, tests/render-matrices.test.mjs, tests/sparks.test.mjs, tests/skidmarks.test.mjs, tests/shrapnel.test.mjs, tests/smoke.test.mjs, npm test, npm run build, and npm run test:browser.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
2026-12-11. Owns the former PERF-36 high-refresh display scope. BrowserGameClock.sample returns undefined under the 10 ms gate or pause. Absence of a gameplay tick alone does not establish that the scene stayed unchanged. PERF-38 owns first-use shaders and PERF-40 owns the shared glass fragment pool. Do not equate the separate 30-mesh shrapnel path with that pool.
<!-- SECTION:NOTES:END -->
