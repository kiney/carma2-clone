import test from "node:test";
import assert from "node:assert/strict";
import { Quaternion, Vector3 } from "three";
import {
  NativeOpponentPlacement,
  nativeRematerializationSectionPose,
} from "../src/physics/opponent-placement.ts";
import { alignNativeRematerializationGround } from "../src/ai/rematerialization-ground.ts";
import { NativePathView } from "../src/ai/path-view.ts";

const section = (a = 0, b = 1) => ({
  nodeIndices: [a, b],
  width: 1,
  minSpeed: [0, 0],
  maxSpeed: [255, 255],
  type: 0,
  oneWay: false,
});
const pathView = (nodes, sections = [section()]) =>
  NativePathView.projected(nodes, sections, [{ section: 0, direction: 1 }]);

function fixture({
  place = () => 0,
  canActivate = () => true,
  admit = () => true,
  position = new Vector3(),
  orientation = new Quaternion(),
  nodes = [new Vector3(0, 0, 0), new Vector3(0, 0, 10)],
  onFallback = () => {},
  world = { raycast: () => null },
} = {}) {
  const events = [];
  let active = false;
  const damageMarker = { damaged: true };
  const car = {
    state: {
      position: position.clone(),
      orientation: orientation.clone(),
      velocity: new Vector3(3, 0, 0),
      angularVelocity: new Vector3(0, 2, 0),
      accForce: 17,
      brakeForce: 23,
      curvature: 4,
    },
    group: { visible: true },
    input: { throttle: 1, brake: 1, steer: 1, handbrake: true },
    properties: { mass: 1200 },
    damageMarker,
  };
  const simulation = {
    isCarPhysicsActive: () => active,
    canActivateCarPhysics: canActivate,
    setCarPhysicsActive: (_car, value) => {
      if (value && !admit()) return false;
      active = value;
      events.push(["active", value]);
      return true;
    },
    rematerializePose: (_car, p, q, v) => {
      car.state.position.copy(p);
      car.state.orientation.copy(q);
      car.state.velocity.copy(v);
      events.push(["reset", p.clone(), q.clone(), v.clone()]);
    },
    sync: () => {},
    testCarPlacement: () => {
      const result = place();
      events.push(["placement", result]);
      return result;
    },
    resetCarSpecialVolume: () => events.push(["volume"]),
  };
  return {
    car,
    events,
    nodes,
    damageMarker,
    active: () => active,
    placement: new NativeOpponentPlacement(
      simulation,
      world,
      nodes,
      [section()],
      onFallback,
    ),
  };
}

test("24 rejected attempts restore admitted pose and fall back once without volume reset", () => {
  let attempts = 0,
    fallbacks = 0;
  const savedPosition = new Vector3(2, 3, 4);
  const savedOrientation = new Quaternion().setFromAxisAngle(
    new Vector3(0, 1, 0),
    0.7,
  );
  const f = fixture({
    place: () => {
      attempts++;
      return 0;
    },
    position: savedPosition,
    orientation: savedOrientation,
    onFallback: () => {
      fallbacks++;
      f.events.push(["fallback"]);
    },
  });
  const admitted = nativeRematerializationSectionPose(
    savedPosition,
    f.nodes[0],
    f.nodes[1],
  );
  const marker = f.car.damageMarker;
  assert.equal(f.placement.onSection(f.car, pathView(f.nodes), 0, 8), 1);
  assert.equal(attempts, 24);
  assert.equal(fallbacks, 1);
  assert.equal(
    f.events.filter(([kind]) => kind === "reset").length,
    24,
    "fallback restores ACT without repeating per-attempt cache reset",
  );
  assert.equal(f.events.filter(([kind]) => kind === "volume").length, 0);
  const firstReset = f.events.findIndex(([kind]) => kind === "reset");
  const activate = f.events.findIndex(
    ([kind, value]) => kind === "active" && value === true,
  );
  const deactivate = f.events.findIndex(
    ([kind, value]) => kind === "active" && value === false,
  );
  const fallback = f.events.findIndex(([kind]) => kind === "fallback");
  assert.ok(activate >= 0 && activate < firstReset);
  assert.ok(deactivate > firstReset && deactivate < fallback);
  assert.equal(f.events.at(-1)[0], "fallback");
  assert.deepEqual(f.car.state.position.toArray(), admitted.position.toArray());
  assert.ok(f.car.state.orientation.angleTo(admitted.orientation) < 1e-6);
  assert.equal(f.active(), false);
  assert.equal(f.car.group.visible, false);
  assert.equal(f.car.damageMarker, marker);
  assert.equal(f.car.damageMarker.damaged, true);
  assert.deepEqual([f.car.state.accForce, f.car.state.brakeForce], [0, 0]);
  assert.deepEqual(f.car.state.velocity.toArray(), [0, 0, 0]);
  assert.deepEqual(f.car.state.angularVelocity.toArray(), [0, 0, 0]);
});

test("production alignment bounds every placement attempt to three world rays on an open road", () => {
  let calls = 0;
  const perAttempt = [];
  const up = new Vector3(0, 1, 0);
  const f = fixture({
    world: {
      raycast(origin, direction, length) {
        calls++;
        return origin.y > 0 && origin.y <= length
          ? { distance: origin.y, normal: up }
          : null;
      },
    },
    place: () => {
      perAttempt.push(calls);
      calls = 0;
      return 0;
    },
  });
  f.placement.onSection(f.car, pathView(f.nodes), 0, 8);
  assert.equal(perAttempt.length, 24);
  assert.deepEqual(new Set(perAttempt), new Set([2, 3]));
});

test("stable ground probes preserve native aligned pose and fraction", () => {
  const pos = new Vector3(1, 0, 3);
  const row = new Vector3(0, 0, 1);
  for (const lower of [0.25, 100]) {
    const ray = (origin, dir) => ({
      fraction: Math.abs(dir.y) < 1 ? lower : origin.y > 1 ? 1 : 0.8,
      normal: new Vector3(0.25, 0.93, 0.2),
    });
    const direct = alignNativeRematerializationGround(pos, row, ray);
    const stable = alignNativeRematerializationGround(pos, row, ray, true);
    assert.deepEqual({ ...stable, queries: direct.queries }, direct);
    assert.equal(stable.queries, 3);
  }
});

test("success on attempt 24 resets special volume once and skips fallback", () => {
  let attempts = 0,
    fallbacks = 0;
  const f = fixture({
    place: () => (++attempts === 24 ? -1 : 0),
    onFallback: () => fallbacks++,
  });
  assert.equal(f.placement.onSection(f.car, pathView(f.nodes), 0, 8), 1);
  assert.equal(attempts, 24);
  assert.equal(f.events.filter(([kind]) => kind === "volume").length, 1);
  assert.equal(f.events.filter(([kind]) => kind === "fallback").length, 0);
  assert.equal(fallbacks, 0);
  assert.equal(f.active(), true);
  assert.equal(f.car.group.visible, true);
  assert.ok(
    f.events.findIndex(([kind, value]) => kind === "active" && value === true) <
      f.events.findIndex(([kind]) => kind === "reset"),
  );
  assert.equal(f.events.at(-1)[0], "volume");
});

test("zero-length onSection preserves incoming orientation before ground placement", () => {
  const zero = [new Vector3(4, 0, 2), new Vector3(4, 0, 2)];
  const q = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.4);
  let orientationAtFirstQuery;
  const world = {
    raycast: () => {
      orientationAtFirstQuery ??= f.car.state.orientation.clone();
      return null;
    },
  };
  const f = fixture({
    position: zero[0],
    orientation: q,
    nodes: zero,
    place: () => -1,
    world,
  });
  f.placement.onSection(f.car, pathView(zero), 0, 5);
  assert.ok(orientationAtFirstQuery.angleTo(q) < 1e-6);
});

test("nearest applies strict five-unit finish forces after exhausted fallback", () => {
  for (const [x, expectedBrake] of [
    [5, false],
    [5.01, true],
  ]) {
    let attempts = 0,
      fallback = 0;
    const nodes = [new Vector3(0, 0, 0), new Vector3(10, 0, 0)];
    const f = fixture({
      position: new Vector3(x, 0, 0),
      nodes,
      place: () => {
        attempts++;
        return 0;
      },
      onFallback: () => {
        fallback++;
        f.events.push(["fallback"]);
      },
    });
    for (const key of ["accForce", "brakeForce"]) {
      let value = f.car.state[key];
      Object.defineProperty(f.car.state, key, {
        configurable: true,
        get: () => value,
        set: (next) => {
          value = next;
          f.events.push(["force", key, next]);
        },
      });
    }
    assert.equal(f.placement.nearest(f.car, 4), 1);
    assert.equal(attempts, 24);
    assert.equal(fallback, 1);
    const fallbackIndex = f.events.findIndex(([kind]) => kind === "fallback");
    const nativeForceIndex = f.events.findIndex(
      ([kind, key, value]) =>
        kind === "force" &&
        ((key === "brakeForce" && value === 15 * f.car.properties.mass) ||
          (key === "accForce" && value === 0.5 * f.car.properties.mass)),
    );
    assert.ok(
      nativeForceIndex > fallbackIndex,
      "nearest wrapper applies its force after fallback",
    );
    assert.equal(
      f.car.state.brakeForce === 15 * f.car.properties.mass,
      expectedBrake,
    );
    assert.equal(
      f.car.state.accForce === 0.5 * f.car.properties.mass,
      !expectedBrake,
    );
  }
});

for (const mode of ["onSection", "nearest"])
  test(`${mode} capacity refusal leaves placement untouched and retries after space frees`, () => {
    let capacity = false;
    let probes = 0;
    const f = fixture({
      canActivate: () => capacity,
      place: () => (++probes, -1),
      position: new Vector3(3, 4, 5),
    });
    const before = f.car.state.position.clone();
    const attempt = () =>
      mode === "nearest"
        ? f.placement.nearest(f.car, 4)
        : f.placement.onSection(f.car, pathView(f.nodes), 0, 4);
    assert.equal(attempt(), 0);
    assert.equal(attempt(), 0);
    assert.equal(probes, 0);
    assert.equal(
      f.events.length,
      0,
      "no activation, resets, probes or fallback",
    );
    assert.deepEqual(f.car.state.position, before);
    assert.equal(f.car.group.visible, false);
    assert.deepEqual(
      [f.car.state.accForce, f.car.state.brakeForce, f.car.state.curvature],
      [0, 0, 0],
    );
    assert.deepEqual(f.car.input, {
      throttle: 0,
      brake: 0,
      steer: 0,
      handbrake: false,
    });
    capacity = true;
    assert.equal(attempt(), 1);
    assert.equal(probes, 1);
    assert.equal(f.active(), true);
    assert.equal(f.car.group.visible, true);
  });

test("an admission refusal keeps the remote pose for the next nearest-road attempt", () => {
  const position = new Vector3(3, 4, 5);
  const orientation = new Quaternion().setFromAxisAngle(
    new Vector3(1, 0, 0),
    0.6,
  );
  let accepted = false;
  const f = fixture({
    position,
    orientation,
    admit: () => accepted,
    place: () => -1,
  });
  assert.equal(f.placement.nearest(f.car, 4), 0);
  assert.deepEqual(f.car.state.position, position);
  assert.deepEqual(f.car.state.orientation, orientation);
  assert.equal(f.active(), false);
  assert.equal(f.car.group.visible, false);
  assert.deepEqual(f.events, []);
  accepted = true;
  assert.equal(f.placement.nearest(f.car, 4), 1);
  assert.equal(f.active(), true);
});
