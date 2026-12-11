---
id: TASK-147
title: >-
  [P2] PERF-32: Spatially index pedestrians, decouple passive peds from
  rigid-body roster, and remove per-frame grounding/blood churn
status: backlog
assignee: []
created_date: '2026-12-06 23:45'
updated_date: '2026-12-11 21:45'
labels:
  - PERF-32
  - priority-2
  - perf-phase-2
  - topic-performance
  - topic-pedestrians
  - topic-physics
dependencies: []
references:
  - src/ped-body-pool.ts
  - src/ped-ordinary-runtime.ts
  - src/ped-ordinary-object-scan.ts
  - src/ped-grounding.ts
  - src/ped-ground-cache.ts
  - src/ped-native-proximity.ts
  - src/ped-blood.ts
  - src/pedestrians.ts
  - src/physics/simulation.ts
  - tests/ped-ordinary-runtime.test.mjs
  - tests/ped-grounding.test.mjs
  - tests/ped-ground-cache.test.mjs
  - tests/ped-blood.test.mjs
priority: high
ordinal: 2005
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Pedestrian runtime and pedestrian physics bodies impose heavy steady-state CPU/GC overhead on crowded maps such as Timber! and drag down VehicleSimulation.step():

1. Unspatialized O(N_peds) full-map loops & O(N_active_peds * N_phil_bodies) object scans:
   - NativePedBodyPool.visitFrame() (src/ped-body-pool.ts L308-343) runs 3 full passes over every enrolled pedestrian, allocates [x, y, z] arrays via vector() twice per ped, and reads cacheEventTimeMs twice (which allocates a new DataView on every read in src/ped-ordinary-runtime.ts L388-399).
   - OrdinaryPedRuntime.sync() (src/ped-ordinary-runtime.ts L958-988) iterates ALL entries 3 times per frame (PedestrianSystem.update, end of OrdinaryPedRuntime.prepare, PedestrianSystem.finishPhysics).
   - PedestrianSystem.updatePresentation() (src/pedestrians.ts L2954-2994) transforms and frustum-tests every non-admitted pedestrian linearly every frame.
   - OrdinaryPedRuntime.scanObjects() (src/ped-ordinary-runtime.ts L798-923) + scanNativeOrdinaryPedObjects() (src/ped-ordinary-object-scan.ts L91-379) scans all hull vertices of all phil.registeredBodies every frame, then linearly scans all ~100 PHIL bodies for every active walking ped (up to ~10,000 checks/frame) with DataView and vector() allocations.

2. Per-frame defensive re-validation, cloning, and dictionary-mode cache thrashing:
   - nativePedGroundingStep() (src/ped-grounding.ts L405) calls checkCache(input.cache) BEFORE checking the retained-triangle fast exit (L418-425). checkCache() validates every cached face (up to 75 faces), allocating 4 temporary [x, y, z] arrays per face = up to 300 arrays per ped per frame even on a cache hit.
   - NativePedGroundCachePool.acquire() (src/ped-ground-cache.ts L10, L67-151) uses fixed small buckets [40, 25, 15, 5] that thrash in crowds, clones every face + 4 vectors on reuse, and executes (for key of Object.keys) delete + Object.assign (L128-130), forcing V8 objects into slow dictionary mode.
   - rescanNativePedProximity() (src/ped-native-proximity.ts L222-457) slices the 300-byte storage buffer, deep-copies up to 75 faces into a Map, and allocates nested Map<number, Map<number, boolean>> per call (up to 2x/frame while fleeing/avoiding).
   - Living-halt recovery (src/ped-ordinary-steering.ts L461-544 & ped-ordinary-recovery.ts L132-196) runs world-face collection and proximity rescan TWICE back-to-back.

3. Passive pedBodies pollute VehicleSimulation.allBodies() and broadphase:
   - simulation.allBodies() (src/physics/simulation.ts L2298-2308) includes all passive in-scope pedBodies. Because walking passive peds update their passive matrix every frame (ped-native-runtime.ts L939), they dirty BodyBroadphase and CorrectionWorkingSet snapshots across the entire rigid-body simulation every tick and consume shared 300-face cache capacity / PHIL slots.
   - preparePedPhysics() (simulation.ts L3338-3368) allocates orientation.clone().invert() twice per pedBody even for passive ones; prepareNativePedBody() (src/physics/ped-body.ts L263-270) and prepareNativePedBoneResource() (src/physics/ped-bone-body.ts L161-259) construct and immediately discard brand-new full body objects on every pool reuse.

4. Blood, giblet, and smear spikes (src/ped-blood.ts):
   - Legacy giblets (L885-1072) allocate a separate MeshBasicMaterial per giblet/slick/smear (up to 332 materials) and never mark landed giblets as settled, firing up to 200 groundAt() raycasts every frame.
   - Native blood impacts run nativeEmission() twice (preflightBlood + nativeHit/nativeSpurt) and allocate a new THREE.Mesh per giblet.

Policy and constraints:
- Per user pedestrian policy (2026-10-30, AGENTS.md), exact original pedestrian behavioral parity is NOT required. Modern spatial algorithms and modern collision admission/grounding are explicitly permitted when they improve robustness and performance.
- MUST preserve: original pedestrian assets/animations, population/mission death counts and objective groups, damage/awards/severing/blood/gore/powerup effects, and all vehicle-fidelity invariants.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Pedestrian admission, presentation culling, and car/object threat scanning use a 2D spatial grid instead of full-map O(N_peds) and O(N_peds * N_phil) linear scans.
- [ ] #2 Passive walking pedestrians are decoupled from VehicleSimulation.allBodies() until proximity/impact activation while preserving hit detection, damage, severing, awards, and mission kill counts.
- [ ] #3 Retained pedestrian grounding no longer runs per-frame checkCache() over all cached faces, ground-cache reuse avoids delete/Object.assign dictionary mode, pooled ped bodies reset in place, and blood/giblets share materials and stop raycasting once settled.
- [ ] #4 Pedestrian gameplay/damage/severing/award/mission tests, npm test, and npm run build pass without regressions.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Audit current pedestrian tests (tests/ped-*.test.mjs) to distinguish tests covering gameplay/asset/damage/severing contracts from tests asserting low-level native cache quirks; update or scope tests honestly where modern algorithms replace legacy cache internals per the 2026-10-30 policy.
2. Add a lightweight 2D XZ spatial grid for pedestrians (e.g., 16-unit cells):
   - Maintain ped cell membership incrementally on spawn and cell-crossing movement.
   - Use the grid to drive camera admission (processDistance / presentationDistance), frustum culling, and nearby threat/object queries instead of scanning all map pedestrians 8+ times per frame.
   - Cache per-frame moving threat/PHIL body bounds once (using cached hull radii, not per-vertex scans) and query only overlapping grid cells in scanObjects().
3. Decouple passive walking pedestrians from VehicleSimulation.allBodies():
   - Do not register passive walking peds in the rigid-body broadphase/solver roster until a moving car, noncar, debris, or projectile enters a fast spatial/bounding-capsule proximity trigger (or combat powerup hits them).
   - Once triggered/hit, promote the ped into active rigid-body / ragdoll physics as usual; when settled/recovered, cleanly remove from allBodies(). This dramatically cuts body count in VehicleSimulation.step() and relieves the 300-face world cache.
4. Remove per-frame validation/cloning/dictionary-mode churn:
   - In src/ped-grounding.ts, move checkCache() out of the per-frame retained fast path (validate only on cache build/rebuild, or remove redundant per-frame re-validation in production).
   - In src/ped-ground-cache.ts, remove delete/Object.assign dictionary-mode mutation; reset fixed fields in place and reuse pooled face slots without deep-cloning 4 vectors per face.
   - Cache DataView instances on process cache records instead of creating new DataView on every getter access.
   - In prepareNativePedBody() / prepareNativePedBoneResource(), reset fields in place instead of calling createNativePedBody() to construct a throwaway object.
   - Deduplicate living-halt recovery world-face collection (reuse preflight result instead of collecting twice).
5. Optimize src/ped-blood.ts:
   - Share MeshBasicMaterials by texture/color instead of allocating up to 332 individual materials.
   - Add a settled boolean to legacy giblets so landed giblets stop firing groundAt() raycasts every frame.
   - Pool giblet meshes instead of allocating/destroying THREE.Mesh on every burst.
6. Run pedestrian unit tests, npm test, npm run build, and a short browser verification on Timber! checking ped counts, hits, severing, awards, and frame time.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
2026-12-11. Separate cold population activation from repeat crowded play. The current Stock crash probe measured a 97.9 ms pedestrian update early in one run and a 3.2 ms median. Check admission and retained grounding before changing passive collision ownership. First visible fragment shader work belongs to PERF-38.

2026-12-11 player session after PERF-39, Stock TIMBER! Eagle 3 Blue, ANGLE AMD Radeon gfx1150 OpenGL 4.6 at 3792 × 2032 with debugger connected. 7382 callbacks over 169.912 active seconds averaged 43.45 FPS with a median of 43 across 169 complete one-second windows. Mean callback wall 19.01 ms, p95 40.6 ms. Average render submission 6.84 ms, combined rivals and pedestrian work 5.00 ms (p95 18.5), complete steps 4.80 ms and remaining work including final damage and smash 2.37 ms. Only three callbacks deferred steps, none in the last 400 frames. Guarded recorder calls totaled 889.5 ms, about 0.12 ms per callback excluding timer overhead. After the first ten seconds no callback interval exceeded 123.4 ms. This confirms uneven ordinary pacing. A reported median regression needs a matched baseline at this resolution with identical debugger state, route and roster. Separate rival and pedestrian costs before attributing population time to pedestrians alone.
<!-- SECTION:NOTES:END -->
