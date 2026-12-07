import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { WorldCollision } from "../src/world.ts";
import { cameraWorldQueries } from "../src/camera/world-queries.ts";

function faceGeometry(points) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(points, 3),
  );
  return geometry;
}

function floor(name, x, z, y = 0, material = "ROAD") {
  const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  mat.name = material;
  const mesh = new THREE.Mesh(
    faceGeometry([x - 1, y, z, x + 1, y, z, x, y, z + 2]),
    mat,
  );
  mesh.name = name;
  return mesh;
}

function worldWith(...meshes) {
  const root = new THREE.Group();
  root.add(...meshes);
  return { root, world: new WorldCollision(root) };
}

function summary(surface) {
  return {
    actor: surface.actor?.name,
    faceIndex: surface.faceIndex,
    a: surface.a.toArray(),
    b: surface.b.toArray(),
    c: surface.c.toArray(),
    material: surface.material,
  };
}

function hitSummary(hit) {
  return (
    hit && {
      distance: hit.distance,
      point: hit.point.toArray(),
      normal: hit.normal.toArray(),
      face: summary(hit.surface),
    }
  );
}

function queryLocal(world, min, max, includeNonSolid = false, envelope) {
  assert.equal(
    typeof world.queryLocalSurfaces,
    "function",
    "WorldCollision exposes its local-face query",
  );
  return world.queryLocalSurfaces(min, max, includeNonSolid, envelope);
}

function legacyRaycast(world, ...args) {
  const queryLocalSurfaces = world.queryLocalSurfaces;
  try {
    // Route the production ray implementation through its original broad query
    // so the expected hit includes the legacy cells, gates and ordering.
    world.queryLocalSurfaces = (min, max, includeNonSolid) =>
      world.querySurfaces(min, max, includeNonSolid);
    return hitSummary(world.raycast(...args));
  } finally {
    world.queryLocalSurfaces = queryLocalSurfaces;
  }
}

function withLegacyCameraQueries(world, run) {
  const queryLocalSurfaces = world.queryLocalSurfaces;
  try {
    world.queryLocalSurfaces = (min, max, includeNonSolid) =>
      world.querySurfaces(min, max, includeNonSolid);
    return run(cameraWorldQueries(world));
  } finally {
    world.queryLocalSurfaces = queryLocalSurfaces;
  }
}

test("local static faces preserve legacy cell/Y gates and source order", () => {
  const { world } = worldWith(
    floor("source-first", 3, 3, 0),
    floor("source-second", 4, 3, 0),
    floor("too-high", 4, 3, 8),
    floor("non-solid", 3, 3, 0, "!ROAD"),
  );
  const min = new THREE.Vector3(0, -1, 0),
    max = new THREE.Vector3(8, 1, 8),
    legacy = world.querySurfaces(min, max, true),
    local = queryLocal(world, min, max, true);

  assert.deepEqual(
    local.map((surface) => surface.actor.name),
    ["source-first", "source-second", "non-solid"],
  );
  assert.deepEqual(
    local,
    legacy.filter((surface) => surface.maxY >= min.y && surface.minY <= max.y),
  );
  assert.deepEqual(
    queryLocal(world, min, max).map((surface) => surface.actor.name),
    ["source-first", "source-second"],
    "default solidity filtering remains compatible with querySurfaces",
  );
});

test("narrow local envelopes filter broad candidates while preserving legacy order", () => {
  const { world } = worldWith(
    floor("left", 1, 1),
    floor("near", 9, 1),
    floor("right", 17, 1),
  );
  const broadMin = new THREE.Vector3(-4, -1, -2),
    broadMax = new THREE.Vector3(20, 1, 5),
    narrow = new THREE.Box3(
      new THREE.Vector3(8.5, -0.1, 0.5),
      new THREE.Vector3(9.5, 0.1, 1.5),
    );
  const broad = world.querySurfaces(broadMin, broadMax, true),
    local = queryLocal(world, broadMin, broadMax, true, narrow);

  assert.deepEqual(
    local.map((surface) => surface.actor.name),
    ["near"],
  );
  const broadOrder = new Map(broad.map((surface, index) => [surface, index]));
  assert.ok(local.every((surface) => broadOrder.has(surface)));
  assert.deepEqual(
    local.map((surface) => broadOrder.get(surface)),
    [...local.map((surface) => broadOrder.get(surface))].sort((a, b) => a - b),
    "local filtering emits an ordered subset of the broad query",
  );
});

test("fat face bounds retain long-triangle barycentric tolerance beyond the exact AABB", () => {
  const long = new THREE.Mesh(
    faceGeometry([-1000, 0, 0, 1000, 0, 0, 0, 0, 1]),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  );
  long.name = "long-face";
  const { world } = worldWith(long),
    envelope = new THREE.Box3(
      new THREE.Vector3(1000.00005, -0.01, -0.001),
      new THREE.Vector3(1000.00005, 0.01, 0.001),
    );
  const candidates = queryLocal(
    world,
    new THREE.Vector3(999.9, -0.1, -0.1),
    new THREE.Vector3(1000.1, 0.1, 0.1),
    true,
    envelope,
  );
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].actor, long);
});

test("Float32 camera boundary rounding retains a face just beyond the double bound", () => {
  const edge = new THREE.Mesh(
    faceGeometry([1, -1, -1, 1, 1, -1, 1, 0, 1]),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  );
  edge.name = "float32-edge";
  const { world } = worldWith(edge),
    local = cameraWorldQueries(world),
    min = new THREE.Vector3(0, -1, -1),
    exactMax = new THREE.Vector3(1, 1, 1),
    slightlyShort = new THREE.Vector3(1 - 1e-9, 1, 1);

  assert.ok(
    slightlyShort.x < 1,
    "the double-precision box ends before the face",
  );
  assert.equal(Math.fround(slightlyShort.x), 1);
  const expected = withLegacyCameraQueries(world, (legacy) =>
    legacy.faces(min, slightlyShort),
  );
  assert.equal(
    expected.length,
    1,
    "the Float32 camera clip accepts the boundary",
  );
  assert.deepEqual(local.faces(min, slightlyShort), expected);
  assert.deepEqual(local.faces(min, slightlyShort), local.faces(min, exactMax));
});

test("ordinary ray hits and camera ray/finite-box results match legacy queries exactly", () => {
  const { world } = worldWith(
    floor("first-equal-hit", 0, 0),
    floor("second-equal-hit", 0, 0),
    floor("behind-camera", 0, 0, -0.5, "!ROAD"),
  );
  const from = new THREE.Vector3(0, 1, 1),
    delta = new THREE.Vector3(0, -2, 0),
    actualRay = hitSummary(world.raycast(from, delta, 2, true)),
    expectedRay = legacyRaycast(world, from, delta, 2, true);
  assert.deepEqual(actualRay, expectedRay);
  assert.equal(
    actualRay.face.actor,
    "first-equal-hit",
    "ties retain source order",
  );

  const actual = cameraWorldQueries(world);
  const actualCameraRay = actual.ray(
    new THREE.Vector3(0, 1, 1),
    new THREE.Vector3(0, -2, 0),
  );
  const min = new THREE.Vector3(-0.25, -0.25, -0.25),
    max = new THREE.Vector3(0.25, 0.25, 0.25);
  const expected = withLegacyCameraQueries(world, (legacy) => ({
    ray: legacy.ray(new THREE.Vector3(0, 1, 1), new THREE.Vector3(0, -2, 0)),
    faces: legacy.faces(min, max),
  }));
  assert.deepEqual(actualCameraRay, expected.ray);
  assert.deepEqual(actual.faces(min, max), expected.faces);
});

test("native wheel rays retain the legacy query path and signed face semantics", () => {
  const grazing = new THREE.Mesh(
    faceGeometry([-1, 1.0005, -1, 1, 1.0005, -1, 0, 1.0005, 1]),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  );
  grazing.name = "negative-fraction-wheel-face";
  const { world } = worldWith(grazing);
  const origin = new THREE.Vector3(0, 1, 0),
    direction = new THREE.Vector3(0, -1, 0),
    narrowEnvelope = new THREE.Box3(
      new THREE.Vector3(-0.01, -1, -0.01),
      new THREE.Vector3(0.01, 1, 0.01),
    ),
    localCandidates = queryLocal(
      world,
      narrowEnvelope.min,
      narrowEnvelope.max,
      false,
      narrowEnvelope,
    ),
    expected = legacyRaycast(world, origin, direction, 2, false, true),
    actual = hitSummary(world.raycast(origin, direction, 2, false, true));
  assert.equal(
    localCandidates.length,
    0,
    "a narrow segment omits the grazing face",
  );
  assert.equal(expected.face.actor, "negative-fraction-wheel-face");
  assert.deepEqual(actual, expected);
  assert.deepEqual(
    hitSummary(world.wheelRaycast(origin, direction, 2)),
    expected,
  );
});

test("dynamic world-collider snapshots append unchanged around local static filtering", () => {
  const staticFace = floor("static", 0, 0),
    movingActor = new THREE.Group(),
    movingFace = floor("moving", 0, 0);
  movingActor.add(movingFace);
  const { world } = worldWith(staticFace);
  const owner = {
    state: {
      position: new THREE.Vector3(),
      predictedPosition: new THREE.Vector3(),
      orientation: new THREE.Quaternion(),
      velocity: new THREE.Vector3(),
      angularVelocity: new THREE.Vector3(),
    },
    properties: {
      mass: 1,
      inertia: new THREE.Vector3(1, 1, 1),
      centerOfMass: new THREE.Vector3(),
      worldFriction: 0,
    },
    hulls: [],
  };
  world.addDynamic(owner, movingActor, true, true);
  const broadMin = new THREE.Vector3(-2, -1, -2),
    broadMax = new THREE.Vector3(2, 1, 4),
    missStatic = new THREE.Box3(
      new THREE.Vector3(30, -1, 30),
      new THREE.Vector3(31, 1, 31),
    );
  let found = queryLocal(world, broadMin, broadMax, true, missStatic);
  assert.deepEqual(found, [world.dynamic.get(owner).surfaces[0]]);
  const oldMovingSurface = found[0],
    oldVertices = [
      oldMovingSurface.a,
      oldMovingSurface.b,
      oldMovingSurface.c,
    ].map((v) => v.toArray());

  movingActor.position.x = 5;
  world.refreshDynamic(owner);
  found = queryLocal(world, broadMin, broadMax, true, missStatic);
  assert.equal(found.length, 1);
  assert.equal(found[0], world.dynamic.get(owner).surfaces[0]);
  assert.notEqual(found[0], oldMovingSurface);
  assert.deepEqual(
    [oldMovingSurface.a, oldMovingSurface.b, oldMovingSurface.c].map((v) =>
      v.toArray(),
    ),
    oldVertices,
    "previous dynamic query rows remain immutable snapshots",
  );
});

test("targeted mutation, rebuild, and newly attached meshes refresh local cached cells", () => {
  const first = floor("first", 0, 0),
    stable = floor("stable", 20, 0),
    owner = new THREE.Group();
  owner.add(first);
  const root = new THREE.Group();
  root.add(owner, stable);
  const world = new WorldCollision(root),
    broadMin = new THREE.Vector3(-3, -1, -3),
    broadMax = new THREE.Vector3(30, 1, 5),
    envelopeAt = (x) =>
      new THREE.Box3(
        new THREE.Vector3(x - 1.1, -0.1, -0.1),
        new THREE.Vector3(x + 1.1, 0.1, 2.1),
      );
  const firstInitial = queryLocal(
      world,
      broadMin,
      broadMax,
      true,
      envelopeAt(0),
    )[0],
    stableInitial = queryLocal(
      world,
      broadMin,
      broadMax,
      true,
      envelopeAt(20),
    )[0];
  assert.equal(firstInitial.actor, first);
  assert.equal(stableInitial.actor, stable);

  owner.position.x = 12;
  world.invalidateActors([owner]);
  assert.equal(
    queryLocal(world, broadMin, broadMax, true, envelopeAt(0)).length,
    0,
  );
  assert.equal(
    queryLocal(world, broadMin, broadMax, true, envelopeAt(12))[0].actor,
    first,
  );
  assert.equal(
    queryLocal(world, broadMin, broadMax, true, envelopeAt(20))[0],
    stableInitial,
  );

  first.geometry = faceGeometry([0, 0, 0, 2, 0, 0, 1, 0, 2]);
  world.invalidateActors([owner]);
  const geometryReplacement = queryLocal(
    world,
    broadMin,
    broadMax,
    true,
    envelopeAt(12),
  )[0];
  assert.notEqual(geometryReplacement, firstInitial);
  assert.equal(geometryReplacement.a.x, 12);

  const added = floor("added", 8, 0);
  owner.add(added);
  world.invalidateActors([owner]);
  assert.deepEqual(
    queryLocal(world, broadMin, broadMax, true, envelopeAt(20)).map(
      (surface) => surface.actor.name,
    ),
    ["added", "stable"],
  );
  world.rebuildStatic();
  assert.deepEqual(
    queryLocal(world, broadMin, broadMax, true, envelopeAt(20)).map(
      (surface) => surface.actor.name,
    ),
    ["added", "stable"],
  );
});

test("warm repeated local queries retain the face cache", () => {
  const { world } = worldWith(floor("cached", 0, 0));
  world.faceDiagnostics = {};
  const min = new THREE.Vector3(-2, -1, -2),
    max = new THREE.Vector3(2, 1, 4);
  const first = queryLocal(world, min, max, true);
  const before = {
    indexBuilds: world.faceDiagnostics.indexBuilds,
    faceBoundsBuilds: world.faceDiagnostics.faceBoundsBuilds,
  };
  const second = queryLocal(world, min, max, true);
  assert.deepEqual(second, first);
  assert.deepEqual(
    {
      indexBuilds: world.faceDiagnostics.indexBuilds,
      faceBoundsBuilds: world.faceDiagnostics.faceBoundsBuilds,
    },
    before,
    "a warm query reuses cell indexes and face bounds",
  );
});

function tiledRayWorld(count = 20) {
  const root = new THREE.Group();
  for (let x = 0; x < count; x++)
    for (let z = 0; z < count; z++) {
      const x0 = x * 4 + 0.25,
        z0 = z * 4 + 0.25;
      const tile = new THREE.Mesh(
        faceGeometry([
          x0,
          0,
          z0,
          x0 + 3.5,
          0,
          z0,
          x0,
          0,
          z0 + 3.5,
          x0 + 3.5,
          0,
          z0,
          x0 + 3.5,
          0,
          z0 + 3.5,
          x0,
          0,
          z0 + 3.5,
        ]),
        new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
      );
      tile.name = `tile-${x}-${z}`;
      root.add(tile);
    }
  return { root, world: new WorldCollision(root) };
}

test("ordinary diagonal ray marching preserves the broad hit with linear cell work", (t) => {
  const { world } = tiledRayWorld();
  const origin = new THREE.Vector3(1, 10, 1),
    delta = new THREE.Vector3(76, -20, 76);
  world.faceDiagnostics = {};
  const actual = hitSummary(world.raycast(origin, delta, delta.length())),
    fast = { ...world.faceDiagnostics };
  world.faceDiagnostics = {};
  const expected = legacyRaycast(world, origin, delta, delta.length()),
    broad = world.faceDiagnostics;
  assert.ok(actual);
  assert.deepEqual(actual, expected);
  assert.equal(fast.rayGridQueries, 1);
  assert.ok(fast.rayCellLookups <= 6 * 20, JSON.stringify(fast));
  assert.ok(
    fast.cellVisits < broad.cellVisits / 2,
    JSON.stringify({ fast, broad }),
  );
  assert.ok(
    fast.ordinaryRayFaceTests < broad.ordinaryRayFaceTests / 2,
    JSON.stringify({ fast, broad }),
  );
  t.diagnostic(
    `${fast.cellVisits}/${broad.cellVisits} cells; ${fast.ordinaryRayFaceTests}/${broad.ordinaryRayFaceTests} triangle tests`,
  );
});

test("vertical rays use one cached cell including padded boundary discovery", () => {
  const { world } = worldWith(
    floor("positive-boundary", 4, 4),
    floor("negative-boundary", -4, -4),
    floor("origin-boundary", 0, 0),
  );
  for (const [x, z] of [
    [4, 4],
    [-4, -4],
    [0, 0],
    [3.999999, 4.000001],
    [4.5, 4.5],
  ]) {
    const origin = new THREE.Vector3(x, 3, z),
      direction = new THREE.Vector3(0, -1, 0);
    world.faceDiagnostics = {};
    const actual = hitSummary(world.raycast(origin, direction, 5)),
      counts = { ...world.faceDiagnostics };
    assert.deepEqual(actual, legacyRaycast(world, origin, direction, 5));
    assert.equal(counts.rayGridQueries, 1);
    assert.equal(counts.rayCellLookups, 1, JSON.stringify(counts));
    world.faceDiagnostics = {};
    assert.deepEqual(hitSummary(world.raycast(origin, direction, 5)), actual);
    assert.equal(world.faceDiagnostics.rayCellLookups, 1);
    assert.equal(world.faceDiagnostics.rayCellBucketBuilds ?? 0, 0);
    assert.equal(
      world.faceDiagnostics.rayCellSourceLookups ?? 0,
      x === 4.5 ? 1 : 0,
    );
  }
});

test("marching direction and spanning faces preserve legacy first-cell tie order", () => {
  const first = new THREE.Mesh(
    faceGeometry([8, 0, 8, 16, 0, 8, 8, 0, 16]),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  );
  first.name = "authored-first";
  const spanning = new THREE.Mesh(
    faceGeometry([0, 0, 0, 32, 0, 0, 0, 0, 32]),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  );
  spanning.name = "legacy-cell-first";
  const { world } = worldWith(first, spanning);
  for (const origin of [
    new THREE.Vector3(24, 12, 24),
    new THREE.Vector3(0, 12, 0),
  ]) {
    const direction = new THREE.Vector3(12, 0, 12).sub(origin),
      length = direction.length() * 2;
    const expected = legacyRaycast(world, origin, direction, length);
    assert.ok(expected);
    assert.equal(expected.face.actor, "legacy-cell-first");
    assert.deepEqual(
      hitSummary(world.raycast(origin, direction, length)),
      expected,
    );
  }
});

test("DDA clips long outside segments and expands its footprint after static mutations", () => {
  const wall = new THREE.Mesh(
    faceGeometry([0, -1, -1, 0, 1, -1, 0, 0, 1]),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  );
  wall.name = "clipped-wall";
  const { root, world } = worldWith(wall);
  for (const sign of [-1, 1]) {
    const origin = new THREE.Vector3(sign * 10000, 0, 0),
      direction = new THREE.Vector3(-sign, 0, 0);
    world.faceDiagnostics = {};
    const actual = hitSummary(world.raycast(origin, direction, 20000)),
      counts = { ...world.faceDiagnostics };
    assert.deepEqual(actual, legacyRaycast(world, origin, direction, 20000));
    assert.ok(actual);
    assert.ok(counts.rayCellLookups <= 4, JSON.stringify(counts));
  }
  wall.position.x = 40;
  world.invalidateActors([wall]);
  const movedOrigin = new THREE.Vector3(45, 0, 0),
    direction = new THREE.Vector3(-1, 0, 0);
  assert.deepEqual(
    hitSummary(world.raycast(movedOrigin, direction, 10)),
    legacyRaycast(world, movedOrigin, direction, 10),
  );
  assert.equal(world.raycast(movedOrigin, direction, 10).point.x, 40);
  const added = floor("late-outside-grid", -40, -40);
  root.add(added);
  world.invalidateActors([root]);
  const from = new THREE.Vector3(-40, 2, -39);
  assert.deepEqual(
    hitSummary(world.raycast(from, new THREE.Vector3(0, -1, 0), 4)),
    legacyRaycast(world, from, new THREE.Vector3(0, -1, 0), 4),
  );
  assert.ok(world.raycast(from, new THREE.Vector3(0, -1, 0), 4));
});

function rayOwner() {
  return {
    state: {
      position: new THREE.Vector3(),
      predictedPosition: new THREE.Vector3(),
      orientation: new THREE.Quaternion(),
      velocity: new THREE.Vector3(),
      angularVelocity: new THREE.Vector3(),
    },
    properties: {
      mass: 1,
      inertia: new THREE.Vector3(1, 1, 1),
      centerOfMass: new THREE.Vector3(),
      worldFriction: 0,
    },
    hulls: [],
  };
}

test("moving world colliders and drivable actors remain available outside the static DDA footprint", () => {
  const { world } = worldWith(floor("distant-static", 100, 100));
  const moving = new THREE.Group(),
    movingFace = floor("moving-world", 0, 0, 1),
    owner = rayOwner();
  moving.add(movingFace);
  world.addDynamic(owner, moving, false, true);
  const drivable = new THREE.Group(),
    drivableFace = floor("drivable", 0, 0, 0.5),
    drivableOwner = rayOwner();
  drivable.add(drivableFace);
  world.addDynamic(drivableOwner, drivable, true, false);
  const origin = new THREE.Vector3(-0.5, 3, 0.5),
    delta = new THREE.Vector3(1, -4, 1);
  for (const x of [0, 30, 0]) {
    moving.position.x = x;
    world.refreshDynamic(owner);
    const actual = hitSummary(world.raycast(origin, delta, delta.length()));
    assert.deepEqual(
      actual,
      legacyRaycast(world, origin, delta, delta.length()),
    );
    if (x === 0) assert.equal(actual?.face.actor, "moving-world");
    else assert.equal(actual?.face.actor, "drivable");
  }
});

test("deterministic rays match full-AABB hits through corners, grid lines and parallel axes", () => {
  const { world } = tiledRayWorld(12);
  const rays = [
    [new THREE.Vector3(0, 6, 0), new THREE.Vector3(48, -12, 48)],
    [new THREE.Vector3(48, 6, 0), new THREE.Vector3(-48, -12, 48)],
    [new THREE.Vector3(4, 6, -4), new THREE.Vector3(0, -8, 60)],
    [new THREE.Vector3(-4, 6, 4), new THREE.Vector3(60, -8, 0)],
    [new THREE.Vector3(2, 1, 2), new THREE.Vector3(40, 0, 40)],
    [new THREE.Vector3(-4, 6, -4), new THREE.Vector3(60, -1e-8, 60)],
  ];
  let seed = 42145;
  const sample = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  for (let i = 0; i < 80; i++) {
    const origin = new THREE.Vector3(
      sample() * 70 - 10,
      sample() * 10 + 0.1,
      sample() * 70 - 10,
    );
    rays.push([
      origin,
      new THREE.Vector3(sample() * 70 - 10, -2, sample() * 70 - 10).sub(origin),
    ]);
  }
  let hits = 0;
  for (const [origin, direction] of rays) {
    const length = direction.length(),
      expected = legacyRaycast(world, origin, direction, length);
    assert.deepEqual(
      hitSummary(world.raycast(origin, direction, length)),
      expected,
    );
    if (expected) hits++;
  }
  assert.ok(hits > 25, `${hits} meaningful ray hits`);
});

test("vertical boundary discovery retains a rounded barycentric hit from the neighboring cell", () => {
  const boundary = new THREE.Mesh(
    faceGeometry([100, 0, -1, 4, 0, 1, 4, 0, -1]),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  );
  const { world } = worldWith(boundary),
    origin = new THREE.Vector3(4 - 2 * Number.EPSILON, 2, 0),
    direction = new THREE.Vector3(0, -1, 0);
  assert.equal(Math.floor(origin.x / 4), 0);
  assert.ok(world.cells.get("1,0") && !world.cells.get("0,0"));
  const expected = legacyRaycast(world, origin, direction, 4);
  assert.ok(
    expected,
    "Three's rounded subtraction accepts the projected boundary",
  );
  assert.deepEqual(hitSummary(world.raycast(origin, direction, 4)), expected);
});

test("vertical bucket invalidation and native Y probes retain legacy snapshots and overrides", () => {
  const face = floor("cached-floor", 0, 0),
    { world } = worldWith(face);
  const origin = new THREE.Vector3(0, 4, 1),
    down = new THREE.Vector3(0, -1, 0);
  const legacyY = () => {
    const query = world.queryLocalSurfaces;
    try {
      world.queryLocalSurfaces = (min, max, includeNonSolid) =>
        world.querySurfaces(min, max, includeNonSolid);
      return world.nativeYBelow(origin);
    } finally {
      world.queryLocalSurfaces = query;
    }
  };
  assert.ok(world.raycast(origin, down, 5));
  world.faceDiagnostics = {};
  assert.deepEqual(world.nativeYBelow(origin), legacyY());
  assert.equal(world.faceDiagnostics.rayCellLookups, 1);
  assert.equal(world.faceDiagnostics.rayCellSourceLookups ?? 0, 0);
  face.position.y = 2;
  world.invalidateActors([face]);
  world.faceDiagnostics = {};
  assert.equal(world.raycast(origin, down, 5).point.y, 2);
  assert.equal(world.faceDiagnostics.rayCellBucketBuilds, 1);
  assert.deepEqual(world.nativeYBelow(origin), legacyY());
  face.userData.worldSmashDisabled = true;
  world.invalidateActors([face]);
  assert.equal(world.raycast(origin, down, 5), null);
  assert.deepEqual(world.nativeYBelow(origin), legacyY());

  let calls = 0;
  world.queryLocalSurfaces = () => {
    calls++;
    return [];
  };
  assert.equal(world.raycast(origin, down, 5), null);
  assert.equal(calls, 1, "ordinary rays preserve custom query outlets");
  world.nativeYBelow(origin);
  assert.equal(calls, 2, "native Y probes preserve custom query outlets");
});

test("dense single-cell verticals read the original cell once without retaining copies", () => {
  const { world } = worldWith(
    ...Array.from({ length: 128 }, (_, i) => floor(`dense-${i}`, 1, 1)),
    floor("sparse-footprint-anchor", 200, 200),
  );
  const origin = new THREE.Vector3(1, 2, 2),
    down = new THREE.Vector3(0, -1, 0);
  const get = world.cells.get.bind(world.cells);
  let reads = 0;
  world.cells.get = (key) => {
    reads++;
    return get(key);
  };
  for (let i = 0; i < 2; i++) {
    reads = 0;
    assert.equal(world.raycast(origin, down, 4)?.surface.actor.name, "dense-0");
    assert.equal(reads, 1);
    assert.equal(
      world.rayVerticalCells.size,
      0,
      "interior cells reuse the original grid index",
    );
  }
  // Repeated sparse/out-of-world fringe probes must not retain empty buckets.
  for (let i = 0; i < 24; i++)
    world.raycast(new THREE.Vector3(100 + i * 4, 2, 100), down, 4);
  assert.equal(world.rayVerticalCells.size, 0);
});

test("equal dynamic and static ray hits retain legacy source-family order", () => {
  const staticFace = floor("static-tie-winner", 0, 0),
    { world } = worldWith(staticFace);
  for (const [name, drivable, worldCollider] of [
    ["world-collider-tie", false, true],
    ["drivable-tie", true, false],
  ]) {
    const actor = new THREE.Group();
    actor.add(floor(name, 0, 0));
    world.addDynamic(rayOwner(), actor, drivable, worldCollider);
  }
  const origin = new THREE.Vector3(-0.5, 2, 0.5),
    direction = new THREE.Vector3(1, -4, 1);
  assert.equal(
    world.raycast(origin, direction, 5).surface.actor.name,
    "static-tie-winner",
  );
  assert.deepEqual(
    hitSummary(world.raycast(origin, direction, 5)),
    legacyRaycast(world, origin, direction, 5),
  );
  staticFace.userData.worldSmashDisabled = true;
  world.invalidateActors([staticFace]);
  assert.equal(
    world.raycast(origin, direction, 5).surface.actor.name,
    "world-collider-tie",
  );
  assert.deepEqual(
    hitSummary(world.raycast(origin, direction, 5)),
    legacyRaycast(world, origin, direction, 5),
  );
});
