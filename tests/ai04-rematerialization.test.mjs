import test from "node:test";
import assert from "node:assert/strict";
import { Box3, Group, Matrix4, Quaternion, Vector3 } from "three";
import {
  createSimulatedCar,
  VehicleSimulation,
} from "../src/physics/simulation.ts";
import { buildBoxHull } from "../src/physics/box-hull.ts";
import { DamageSystem } from "../src/damage.ts";
import { NativeCrashRecord } from "../src/physics/crash-record.ts";
import { NativeOpponentPlacement } from "../src/physics/opponent-placement.ts";
import { NativePathView } from "../src/ai/path-view.ts";
import { RenderPoses } from "../src/render-pose.ts";
import { NATIVE_PHIL_NORMAL_CAPACITY } from "../src/physics/phil-registry.ts";

function fixture(t, { checkTraction = false } = {}) {
  const world = { querySurfaces: () => [], raycast: () => null };
  const sim = new VehicleSimulation(world, new Group());
  t.after(() => sim.dispose());
  const originalPosition = new Vector3(2, 3, 4);
  const originalOrientation = new Quaternion().setFromAxisAngle(
    new Vector3(1, 0, 0),
    0.7,
  );
  const car = {
    group: new Group(),
    state: {
      position: originalPosition.clone(),
      orientation: originalOrientation.clone(),
      velocity: new Vector3(3, 4, 5),
      angularVelocity: new Vector3(1, 2, 3),
      wheelLengths: [1, 2, 3, 4],
      tractionControl: false,
      accForce: 17,
      brakeForce: 23,
      curvature: 4,
    },
    properties: { mass: 1200 },
    motion: { suspensionBase: { rideHeight: 0.2 } },
    crashRecord: new NativeCrashRecord(),
    poseEpoch: 0,
  };
  car.crashRecord.resetDirection(originalOrientation);
  const resets = [],
    checks = [];
  let active = false,
    fallback;
  // Retain the real per-attempt reset/cache implementation. The fixture has
  // no PHIL roster; activity and obstruction are explicit source boundaries.
  sim.isCarPhysicsActive = () => active;
  sim.canActivateCarPhysics = () => true;
  sim.setCarPhysicsActive = (_car, value) => {
    active = value;
    return true;
  };
  sim.wakeQuietPhysics = () => {};
  const reset = sim.rematerializePose.bind(sim);
  sim.rematerializePose = (...args) => {
    reset(...args);
    resets.push({
      position: car.state.position.clone(),
      orientation: car.state.orientation.clone(),
      direction: car.crashRecord.cachedDirection.clone(),
    });
  };
  sim.testCarPlacement = () => {
    checks.push({
      direction: car.crashRecord.cachedDirection.clone(),
      tractionControl: car.state.tractionControl,
    });
    // A previous failed attempt may leave arbitrary tyre-control state;
    // every following native reset must independently re-enable traction.
    if (checkTraction) car.state.tractionControl = false;
    return 0;
  };
  // A zero-length section preserves the admitted tilted actor matrix. Native
  // attempt alignment still replaces tilt with saved yaw on the first retry.
  const nodes = [originalPosition.clone(), originalPosition.clone()];
  const sections = [
    {
      nodeIndices: [0, 1],
      width: 1,
      minSpeed: [0, 0],
      maxSpeed: [255, 255],
      type: 0,
      oneWay: false,
    },
  ];
  const placement = new NativeOpponentPlacement(
    sim,
    world,
    nodes,
    sections,
    () => {
      fallback = {
        position: car.state.position.clone(),
        orientation: car.state.orientation.clone(),
        actorPosition: car.group.position.clone(),
        actorOrientation: car.group.quaternion.clone(),
        direction: car.crashRecord.cachedDirection.clone(),
      };
    },
  );
  const run = () =>
    placement.onSection(
      car,
      NativePathView.projected(nodes, sections, [{ section: 0, direction: 1 }]),
      0,
      8,
    );
  return {
    car,
    run,
    resets,
    checks,
    originalPosition,
    originalOrientation,
    fallback: () => fallback,
    active: () => active,
  };
}

test("exhausted rematerialization performs exactly 24 per-attempt resets", (t) => {
  const f = fixture(t);
  assert.equal(f.run(), 1);
  assert.equal(f.checks.length, 24);
  assert.equal(
    f.resets.length,
    24,
    "native exhaustion restores ACT without a 25th per-attempt cache reset",
  );
});

test("exhausted fallback restores actor pose while retaining last attempt direction for teleport", (t) => {
  const f = fixture(t);
  f.run();
  const fallback = f.fallback();
  assert.equal(f.checks.length, 24);
  assert.ok(
    f.checks
      .at(-1)
      .direction.distanceTo(
        new Vector3(0, 0, -1).applyQuaternion(f.originalOrientation),
      ) > 0.1,
    "tilted saved pose differs meaningfully from last yaw-aligned attempt",
  );
  assert.deepEqual(fallback.position.toArray(), f.originalPosition.toArray());
  assert.deepEqual(
    fallback.actorPosition.toArray(),
    f.originalPosition.toArray(),
  );
  assert.ok(fallback.orientation.angleTo(f.originalOrientation) < 1e-6);
  assert.ok(fallback.actorOrientation.angleTo(f.originalOrientation) < 1e-6);
  assert.equal(f.active(), false);
  assert.equal(f.car.group.visible, false);
  assert.deepEqual(
    fallback.direction.toArray(),
    f.checks.at(-1).direction.toArray(),
    "TeleportOpponentToNearestSafeLocation reads the last cached direction",
  );
});

test("each rematerialization attempt enables traction control before sensible-place test", (t) => {
  const f = fixture(t, { checkTraction: true });
  f.run();
  assert.equal(f.checks.length, 24);
  assert.ok(
    f.checks.every((entry) => entry.tractionControl === true),
    "HW 0x4a8b0b stores car.traction_control=1 before every test at 0x4a8bb4",
  );
});

function flatWorld(y = 0) {
  const floor = {
    a: new Vector3(-200, y, -200),
    b: new Vector3(-200, y, 200),
    c: new Vector3(200, y, 200),
    normal: new Vector3(0, 1, 0),
    material: "ROAD",
    modifier: { wallFriction: 0.4, tyreFriction: 1, rollingResistance: 0.01 },
    faceIndex: 0,
    enabled: true,
  };
  const floor2 = {
    ...floor,
    a: new Vector3(-200, y, -200),
    b: new Vector3(200, y, 200),
    c: new Vector3(200, y, -200),
    faceIndex: 1,
  };
  return {
    querySurfaces: () => [floor, floor2],
    collectFaces: () => [floor, floor2],
    raycast: (origin, direction, maxDistance) => {
      if (direction.y >= -1e-6) return null;
      const t = (y - origin.y) / direction.y;
      if (t < 0 || t > maxDistance) return null;
      return {
        distance: t,
        point: origin.clone().addScaledVector(direction, t),
        normal: new Vector3(0, 1, 0),
        surface: floor,
      };
    },
    modifier: () => floor.modifier,
  };
}

function syntheticCarText() {
  return `VERSION 2
BUZZ.TXT
0.46
START OF MECHANICS STUFF version 1
0.5
1
1
4
155
5
normal
none
CAR.ACT
none
0,0.15,0
0.6
0.6,0.3,1.0
50
4
0
Front left
FL.ACT
-0.25,0.1,-0.35
1
0
0.02
1
0.8
80,81
1.5
0.05
1
Front right
FR.ACT
0.25,0.1,-0.35
1
0
0.02
1
0.8
80,81
1.5
0.05
2
Rear left
RL.ACT
-0.25,0.1,0.35
0
1
0.02
1
0.8
79,80
1.5
0.05
3
Rear right
RR.ACT
0.25,0.1,0.35
0
1
0.02
1
0.8
79,80
1.5
0.05
1
box
-0.3,0,-0.5
0.3,0.3,0.5
0
END OF MECHANICS STUFF`;
}

function carWithJointedWing(t) {
  const scene = new Group();
  const world = flatWorld(0);
  const sim = new VehicleSimulation(world, scene);
  t.after(() => sim.dispose());
  const carGroup = new Group();
  carGroup.name = "BUZZ";
  scene.add(carGroup);
  const carText = syntheticCarText();
  const damage = new DamageSystem(null, carGroup, carText);
  const car = createSimulatedCar(
    carGroup,
    carText,
    damage,
    new Vector3(5.293, 1.109, -11.861),
    0,
    false,
  );
  sim.add(car);
  const wingActor = new Group();
  wingActor.name = "BULRWNG.DAT";
  scene.add(wingActor);
  car.damage.runtimeParts.push({
    actor: wingActor,
    originalParent: carGroup,
    originalTransform: new Matrix4(),
    bounds: new Box3(),
    part: { smashes: [] },
    state: { phase: 1, queuedAt: null, type: 1 },
  });
  const anchor = new Vector3(-0.189, 0.085, 0.244);
  const wing = {
    actor: wingActor,
    owner: car,
    part: 0,
    overlapRecovery: false,
    overlapDetected: false,
    worldRecovery: false,
    worldOverlapDetected: false,
    state: {
      position: car.state.position.clone(),
      orientation: car.state.orientation.clone(),
      velocity: new Vector3(0.75, -0.05, -0.05),
      angularVelocity: new Vector3(0.09, -1.32, -1.3),
    },
    properties: {
      mass: 0.012,
      inertia: new Vector3(0.0001, 0.0001, 0.0001),
      centerOfMass: new Vector3(-0.18, 0.1, 0.2),
      worldFriction: 0.5,
      objectFriction: 0.5,
    },
    hulls: [
      buildBoxHull(
        new Vector3(-0.25, 0.02, 0.15),
        new Vector3(-0.12, 0.16, 0.32),
      ),
    ],
    joint: {
      type: "ball",
      parent: car,
      child: null,
      parentAnchor: anchor.clone(),
      childAnchor: anchor.clone(),
      planeLimits: [
        {
          childDirection: new Vector3(-0.01, 0.99995, 0),
          parentNormal: new Vector3(-1, 0, 0),
        },
        {
          childDirection: new Vector3(-0.01, 0, -0.99995),
          parentNormal: new Vector3(-1, 0, 0),
        },
      ],
    },
  };
  wing.joint.child = wing;
  sim.debris.push(wing);
  assert.equal(sim.phil.addActiveImmediate(wing), 0);
  return { sim, car, wing };
}

test("rematerializePose and setCarPhysicsActive realign attached jointed debris across long teleports", (t) => {
  const { sim, car, wing } = carWithJointedWing(t);
  sim.setCarPhysicsActive(car, false);
  assert.equal(sim.phil.getHeader(wing), null);
  assert.equal(wing.actor.visible, false);
  assert.equal(wing.state.velocity.length(), 0);

  const nextPos = new Vector3(53.935, 1.196, 15.496);
  const nextOri = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1.1);
  const nextVel = new Vector3(-1.92, 0, -0.29);
  sim.rematerializePose(car, nextPos, nextOri, nextVel);
  sim.setCarPhysicsActive(car, true);

  const parentWorldAnchor = wing.joint.parentAnchor
    .clone()
    .applyQuaternion(car.state.orientation)
    .add(car.state.position);
  const childWorldAnchor = wing.joint.childAnchor
    .clone()
    .applyQuaternion(wing.state.orientation)
    .add(wing.state.position);
  assert.ok(
    parentWorldAnchor.distanceTo(childWorldAnchor) < 1e-6,
    "joint anchors must remain coincident after rematerialization",
  );
  assert.ok(wing.state.velocity.distanceTo(nextVel) < 1e-6);
  assert.equal(wing.actor.visible, true);
  assert.ok(
    sim.phil.getHeader(wing),
    "wing re-registers in PHIL on activation",
  );
  assert.ok(wing.actor.position.distanceTo(wing.state.position) < 1e-6);

  // Stepping physics must remain calm (no runaway 14,500-unit velocity explosion).
  for (let i = 0; i < 5; i++) sim.step();
  assert.ok(
    car.state.velocity.length() < 20,
    `car velocity stayed finite/calm: ${car.state.velocity.length()}`,
  );
  assert.ok(
    wing.state.velocity.length() < 20,
    `wing velocity stayed finite/calm: ${wing.state.velocity.length()}`,
  );
  assert.ok(
    wing.state.angularVelocity.length() < 50,
    `wing omega stayed finite/calm: ${wing.state.angularVelocity.length()}`,
  );
});

test("direct reactivation after remote motion and reset() also realign attached jointed debris", (t) => {
  const { sim, car, wing } = carWithJointedWing(t);
  sim.setCarPhysicsActive(car, false);
  // Simulate cheaty remote motion without rematerializePose before direct activation.
  car.state.position.set(120, 2, -80);
  car.state.orientation.setFromAxisAngle(new Vector3(0, 1, 0), -0.8);
  car.state.velocity.set(2, 0, -1);
  sim.setCarPhysicsActive(car, true);
  assert.ok(wing.state.position.distanceTo(car.state.position) < 1e-6);
  assert.ok(wing.state.orientation.angleTo(car.state.orientation) < 1e-6);
  assert.equal(wing.actor.visible, true);

  // reset() uprighting the car also keeps jointed debris aligned.
  car.state.heading = 0.5;
  car.state.position.set(10, 1.5, 10);
  sim.reset(car);
  assert.ok(wing.state.position.distanceTo(car.state.position) < 1e-6);
  assert.ok(wing.state.orientation.angleTo(car.state.orientation) < 1e-6);
});

// Build the initial pose from independently specified relative rotations and
// unequal anchors, so resetting every child to its parent cannot satisfy it.
function articulatedCar(t) {
  const { sim, car, wing } = carWithJointedWing(t);
  car.state.orientation.setFromAxisAngle(
    new Vector3(1, 2, -1).normalize(),
    0.63,
  );
  const wingRotation = new Quaternion().setFromAxisAngle(
    new Vector3(0.3, -0.5, 1).normalize(),
    (138 * Math.PI) / 180,
  );
  wing.joint.childAnchor.set(0.08, -0.12, 0.19);
  const tip = {
    ...wing,
    actor: new Group(),
    state: {
      position: new Vector3(),
      orientation: new Quaternion(),
      velocity: new Vector3(),
      angularVelocity: new Vector3(),
    },
    joint: {
      type: "ball",
      parent: wing,
      child: null,
      parentAnchor: new Vector3(-0.16, 0.09, 0.27),
      childAnchor: new Vector3(0.04, -0.08, -0.13),
      planeLimits: [],
    },
  };
  tip.actor.name = "NESTED_WING_TIP";
  wing.actor.parent.add(tip.actor);
  tip.joint.child = tip;
  const tipRotation = new Quaternion().setFromAxisAngle(
    new Vector3(-1, 0.2, 0.7).normalize(),
    -0.82,
  );
  const links = [
    [wing, wingRotation],
    [tip, tipRotation],
  ];
  for (const [body, relative] of links) {
    const parent = body.joint.parent;
    body.state.orientation.copy(parent.state.orientation).multiply(relative);
    body.state.position
      .copy(body.joint.parentAnchor)
      .applyQuaternion(parent.state.orientation)
      .add(parent.state.position)
      .sub(
        body.joint.childAnchor.clone().applyQuaternion(body.state.orientation),
      );
    body.actor.position.copy(body.state.position);
    body.actor.quaternion.copy(body.state.orientation);
  }
  sim.debris.push(tip);
  assert.equal(sim.phil.addActiveImmediate(tip), 0);
  sim.sync(car);
  return { sim, car, wing, tip, links };
}

function assertArticulation(links) {
  for (const [body, relative] of links) {
    const parent = body.joint.parent;
    const actual = parent.state.orientation
      .clone()
      .invert()
      .multiply(body.state.orientation);
    assert.ok(
      actual.angleTo(relative) < 1e-6,
      `${body.actor.name} preserves its damaged relative joint orientation`,
    );
    const parentAnchor = body.joint.parentAnchor
      .clone()
      .applyQuaternion(parent.state.orientation)
      .add(parent.state.position);
    const childAnchor = body.joint.childAnchor
      .clone()
      .applyQuaternion(body.state.orientation)
      .add(body.state.position);
    assert.ok(
      parentAnchor.distanceTo(childAnchor) < 1e-6,
      `${body.actor.name} anchors coincide after moving the hierarchy`,
    );
    assert.ok(
      body.actor
        .getWorldQuaternion(new Quaternion())
        .angleTo(body.state.orientation) < 1e-6,
    );
    assert.ok(
      body.actor
        .getWorldPosition(new Vector3())
        .distanceTo(body.state.position) < 1e-6,
    );
  }
}

function freeDebris(sim, source) {
  const body = {
    ...source,
    actor: new Group(),
    joint: undefined,
    state: {
      position: new Vector3(16, 12, 9),
      orientation: new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.4),
      velocity: new Vector3(3, 2, 1),
      angularVelocity: new Vector3(0.2, 0.3, 0.4),
    },
  };
  source.actor.parent.add(body.actor);
  sim.debris.push(body);
  assert.equal(sim.phil.addActiveImmediate(body), 0);
  return body;
}

function snapshotBody(body) {
  return {
    position: body.state.position.toArray(),
    orientation: body.state.orientation.toArray(),
    velocity: body.state.velocity.toArray(),
    angularVelocity: body.state.angularVelocity.toArray(),
    visible: body.actor.visible,
  };
}

test("remote activation preserves a 138-degree wing and nested joint rotations without moving free debris", (t) => {
  const { sim, car, wing, links } = articulatedCar(t);
  const free = freeDebris(sim, wing);
  const freeBefore = snapshotBody(free);
  const freeHeader = sim.phil.getHeader(free);
  const renderPoses = new RenderPoses();
  renderPoses.capture([car, ...links.map(([body]) => body)]);
  assert.equal(sim.setCarPhysicsActive(car, false), true);
  car.state.position.set(120, 4, -80);
  car.state.orientation.setFromAxisAngle(
    new Vector3(-1, 3, 2).normalize(),
    -1.2,
  );
  car.state.velocity.set(2, 0, -1);
  assert.equal(sim.setCarPhysicsActive(car, true), true);
  assertArticulation(links);
  for (const [body] of links) {
    const renderedPosition = new Vector3();
    const renderedOrientation = new Quaternion();
    renderPoses.sample(body, 0.35, renderedPosition, renderedOrientation);
    assert.ok(
      renderedPosition.distanceTo(body.state.position) < 1e-6,
      "a remote reactivation never interpolates attached debris across the map",
    );
    assert.ok(
      renderedOrientation.angleTo(body.state.orientation) < 1e-6,
      "rendering immediately uses the preserved joint orientation at the new pose",
    );
    renderPoses.apply(body, body.actor, 0.35);
    assert.ok(
      body.actor
        .getWorldPosition(new Vector3())
        .distanceTo(body.state.position) < 1e-6,
    );
    renderPoses.restore();
    assert.ok(body.state.velocity.distanceTo(car.state.velocity) < 1e-6);
    assert.equal(body.actor.visible, true);
    assert.ok(sim.phil.getHeader(body));
  }
  assert.deepEqual(snapshotBody(free), freeBefore);
  assert.equal(sim.phil.getHeader(free), freeHeader);
});

test("repeated obstructed placement attempts retain damaged nested rotations until successful retry", (t) => {
  const { sim, car, links } = articulatedCar(t);
  assert.equal(sim.setCarPhysicsActive(car, false), true);
  car.state.position.set(25, 2, -20);
  car.state.orientation.setFromAxisAngle(new Vector3(0, 1, 0), 0.9);
  const nodes = [new Vector3(20, 2, -30), new Vector3(20, 2, 30)];
  const sections = [
    {
      nodeIndices: [0, 1],
      width: 3,
      minSpeed: [0, 0],
      maxSpeed: [255, 255],
      type: 0,
      oneWay: false,
    },
  ];
  let attempts = 0;
  sim.testCarPlacement = () => {
    assertArticulation(links);
    return ++attempts < 4 ? 0 : -1;
  };
  const placement = new NativeOpponentPlacement(
    sim,
    flatWorld(),
    nodes,
    sections,
  );
  assert.equal(
    placement.onSection(
      car,
      NativePathView.projected(nodes, sections, [{ section: 0, direction: 1 }]),
      0,
      8,
    ),
    1,
  );
  assert.equal(attempts, 4);
  assert.equal(sim.isCarPhysicsActive(car), true);
  assert.equal(car.group.visible, true);
  assertArticulation(links);
});

test("PHIL admission reserves the complete attached hierarchy and retries after capacity becomes available", (t) => {
  const { sim, car, wing, links } = articulatedCar(t);
  const free = freeDebris(sim, wing);
  const freeBefore = snapshotBody(free);
  const freeHeader = sim.phil.getHeader(free);
  assert.equal(sim.setCarPhysicsActive(car, false), true);
  // The AI dispatcher owns the car ACT's remote visibility; simulation owns
  // attached debris visibility and must preserve this hidden admission state.
  car.group.visible = false;
  const fillers = [];
  while (sim.phil.freeCount > 1) {
    // Real registry headers, without adding irrelevant simulation bodies.
    const filler = {
      ...free,
      actor: new Group(),
      state: {
        ...free.state,
        velocity: new Vector3(),
        angularVelocity: new Vector3(),
      },
    };
    assert.equal(sim.phil.addActiveImmediate(filler), 0);
    fillers.push(filler);
  }
  assert.equal(sim.phil.count, NATIVE_PHIL_NORMAL_CAPACITY - 1);
  assert.equal(sim.canActivateCarPhysics(car), false);
  assert.equal(sim.setCarPhysicsActive(car, true), false);
  assert.equal(
    sim.phil.freeCount,
    1,
    "failed admission consumes no partial headers",
  );
  assert.equal(sim.isCarPhysicsActive(car), false);
  assert.equal(car.group.visible, false);
  const activeBodies = sim.allBodies();
  for (const body of [car, ...links.map(([body]) => body)]) {
    assert.equal(sim.phil.getHeader(body), null);
    assert.equal(
      activeBodies.includes(body),
      false,
      "failed hierarchy is excluded from simulation",
    );
    assert.equal((body.actor ?? body.group).visible, false);
  }
  assert.deepEqual(snapshotBody(free), freeBefore);
  assert.equal(sim.phil.getHeader(free), freeHeader);
  assert.ok(activeBodies.includes(free), "unattached debris remains simulated");
  const nodes = [new Vector3(0, 2, 0), new Vector3(0, 2, 20)];
  const sections = [
    {
      nodeIndices: [0, 1],
      width: 3,
      minSpeed: [0, 0],
      maxSpeed: [255, 255],
      type: 0,
      oneWay: false,
    },
  ];
  let placementChecks = 0;
  sim.testCarPlacement = () => {
    placementChecks++;
    return -1;
  };
  const placement = new NativeOpponentPlacement(
    sim,
    flatWorld(),
    nodes,
    sections,
  );
  const runPlacement = () =>
    placement.onSection(
      car,
      NativePathView.projected(nodes, sections, [{ section: 0, direction: 1 }]),
      0,
      8,
    );
  assert.doesNotThrow(
    runPlacement,
    "capacity pressure is a retryable admission failure",
  );
  assert.equal(
    placementChecks,
    0,
    "an unregistered hierarchy cannot pass placement",
  );
  assert.equal(sim.isCarPhysicsActive(car), false);
  assert.equal(car.group.visible, false);
  assert.equal(sim.phil.freeCount, 1);
  for (const [body] of links) {
    assert.equal(body.actor.visible, false);
    assert.equal(sim.phil.getHeader(body), null);
  }

  sim.phil.remove(fillers.pop());
  sim.phil.remove(fillers.pop());
  assert.equal(sim.phil.freeCount, 3);
  car.state.position.set(-45, 3, 72);
  car.state.orientation.setFromAxisAngle(
    new Vector3(1, -2, 3).normalize(),
    1.4,
  );
  assert.equal(sim.canActivateCarPhysics(car), true);
  assert.equal(runPlacement(), 1);
  assert.equal(placementChecks, 1);
  assert.equal(sim.phil.freeCount, 0);
  assert.equal(sim.isCarPhysicsActive(car), true);
  assert.equal(car.group.visible, true);
  for (const [body] of links) {
    assert.ok(sim.phil.getHeader(body));
    assert.equal(body.actor.visible, true);
    assert.ok(sim.allBodies().includes(body));
  }
  assertArticulation(links);
  assert.deepEqual(snapshotBody(free), freeBefore);
});

test("a rejected child registration rolls back the car and permits the next admission", (t) => {
  const { sim, car, wing } = carWithJointedWing(t);
  sim.setCarPhysicsActive(car, false);
  const register = sim.phil.addActiveImmediate.bind(sim.phil);
  sim.phil.addActiveImmediate = (body) => {
    if (body !== wing) return register(body);
    assert.ok(sim.phil.getHeader(car));
    return 1;
  };
  assert.equal(sim.setCarPhysicsActive(car, true), false);
  assert.equal(sim.isCarPhysicsActive(car), false);
  assert.equal(sim.phil.getHeader(car), null);
  assert.equal(sim.phil.getHeader(wing), null);
  assert.equal(wing.actor.visible, false);
  sim.phil.addActiveImmediate = register;
  assert.equal(sim.setCarPhysicsActive(car, true), true);
  assert.ok(sim.phil.getHeader(car));
  assert.ok(sim.phil.getHeader(wing));
  assert.equal(wing.actor.visible, true);
});
