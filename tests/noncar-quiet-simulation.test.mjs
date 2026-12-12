import test from "node:test";
import assert from "node:assert/strict";
import {
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  Vector3,
} from "three";
import { WorldCollision } from "../src/world.ts";
import { buildBoxHull } from "../src/physics/box-hull.ts";
import { VehicleSimulation } from "../src/physics/simulation.ts";
import { createNonCarBody } from "../src/physics/noncar-body.ts";

const floor = {
  a: new Vector3(-10, 0, -10),
  b: new Vector3(-10, 0, 10),
  c: new Vector3(10, 0, -10),
  normal: new Vector3(0, 1, 0),
  material: "0",
  enabled: true,
  modifier: { tyreFriction: 1, wallFriction: 1, bumpiness: 0 },
};
function prop(position = [-0.1, 0.051, -0.1]) {
  const actor = new Group();
  actor.position.fromArray(position);
  actor.name = "&50!0000.ACT";
  actor.userData.noncarPulled = true;
  const body = createNonCarBody(actor, {
    index: 50,
    version: 101,
    centerOfMass: [0, 0, 0],
    attachedCenterOfMass: [0, 0, 0],
    shapes: [
      {
        kind: "box",
        bounds: { min: [-0.05, -0.05, -0.05], max: [0.05, 0.05, 0.05] },
      },
    ],
    extraPoints: [],
    freeMass: 1,
    attachedMass: 1,
    inertiaDimensions: [0.1, 0.1, 0.1],
    inertiaPerMass: [0.001, 0.001, 0.001],
    snapAngleDegrees: 0,
    minimumTorque: 0,
    shrapnelMaterials: [],
    worldFriction: 1,
    objectFriction: 0,
    riseWhenHit: false,
    riseWhenDrivenOn: false,
    drivableOn: false,
    infiniteInertia: false,
    ignoreWorldCollisions: false,
    blockCamera: false,
    sparky: false,
  });
  body.motor.sleeping = false;
  body.properties.immovable = false;
  return body;
}
function simulation(surfaces = [floor]) {
  return new VehicleSimulation(
    {
      raycast() {
        return null;
      },
      querySurfaces() {
        return surfaces;
      },
      // Pure force/quiet fixture has no renderer/native ACT ownership.
      setNonCarParticipation() {},
      addDynamic() {},
      removeDynamic() {},
    },
    new Group(),
  );
}
test("free ordinary prop uses contact/gravity quiet criterion, independent of motor sleep", () => {
  const sim = simulation(),
    body = prop();
  sim.addNonCar(body);
  const initialInertia = body.properties.inertia.clone();
  let firstSleep = -1;
  for (let i = 0; i < 30; i++) {
    sim.step();
    if (sim.nativeNonCarQuietState(body)?.doNothing) {
      firstSleep = i;
      break;
    }
  }
  assert.ok(
    firstSleep >= 0,
    "actual supported floor contacts never reached source ec",
  );
  assert.equal(
    body.motor.sleeping,
    false,
    "ec was substituted with motor sleep",
  );
  assert.equal(body.properties.immovable, true);
  assert.equal(body.state.velocity.lengthSq(), 0);
  assert.equal(body.state.angularVelocity.lengthSq(), 0);
  assert.ok(
    body.properties.inertia.distanceTo(initialInertia) < 1e-9,
    "temporary moments leaked",
  );
  const p = body.state.position.clone();
  sim.step();
  assert.ok(
    body.state.position.equals(p),
    "asleep prop integrated or acquired gravity",
  );
  assert.equal(sim.nativeNonCarQuietState(body).inertiaScale, 1);
});
test("airborne prop remains active even after many steps; elapsed time grants no ec", () => {
  const sim = simulation([]),
    body = prop([0, 100, 0]);
  sim.addNonCar(body);
  for (let i = 0; i < 100; i++) sim.step();
  const state = sim.nativeNonCarQuietState(body);
  assert.equal(state.doNothing, false);
  assert.equal(body.properties.immovable, false);
  assert.ok(body.state.velocity.y < -5);
  assert.equal(state.lastResult.gate, "linear-speed");
});
test("unsupported authored translation joint does not receive generic free-body quiet ownership", () => {
  const sim = simulation([]),
    body = prop([0, 1, 0]);
  body.mechanics.worldJoint = {
    kind: "translation",
    position: [0, 0, 0],
    axis: [0, 1, 0],
    travel: 1,
    forwardResistance: 0,
    reverseResistance: 0,
    forwardAcceleration: 1,
    reverseAcceleration: 1,
  };
  sim.addNonCar(body);
  sim.step();
  assert.equal(sim.nativeNonCarQuietState(body), null);
});

test("body impact wakes a source-quiet prop and repeats the contact solve", () => {
  const sim = simulation(),
    resting = prop();
  sim.addNonCar(resting);
  for (
    let i = 0;
    i < 30 && !sim.nativeNonCarQuietState(resting)?.doNothing;
    i++
  )
    sim.step();
  assert.equal(sim.nativeNonCarQuietState(resting).doNothing, true);
  const incoming = prop([
    resting.state.position.x - 0.15,
    resting.state.position.y + 0.035,
    resting.state.position.z,
  ]);
  incoming.state.velocity.x = 2;
  sim.addNonCar(incoming);
  sim.step();
  assert.equal(sim.nativeNonCarQuietState(resting).doNothing, false);
  assert.equal(resting.properties.immovable, false);
  assert.ok(
    sim.lastImpacts.some(
      (row) =>
        row.normalImpulse > 0 &&
        ((row.a === resting && row.b === incoming) ||
          (row.a === incoming && row.b === resting)),
    ),
  );
  assert.ok(
    resting.state.velocity.x > 0,
    "newly awake prop received no momentum",
  );
});

test("accepted pair geometry wakes ec before any lambda; world and two asleep leaves do not", () => {
  const sim = simulation(),
    left = prop(),
    right = prop([-0.6, 0.051, -0.1]);
  sim.addNonCar(left);
  sim.addNonCar(right);
  for (let i = 0; i < 30; i++) sim.step();
  assert.equal(sim.nativeNonCarQuietState(left).doNothing, true);
  assert.equal(sim.nativeNonCarQuietState(right).doNothing, true);
  const row = {
    a: left,
    b: right,
    point: left.state.position.clone(),
    normal: new Vector3(1, 0, 0),
    sourceType: 5,
  };
  // Exact accepted geometry→activation seam; no solver/lambda exists yet.
  sim.preparePedContacts([row]);
  assert.equal(sim.nativeNonCarQuietState(left).doNothing, true);
  assert.equal(sim.nativeNonCarQuietState(right).doNothing, true);
  sim.preparePedContacts([{ ...row, b: undefined, sourceType: 1 }]);
  assert.equal(sim.nativeNonCarQuietState(left).doNothing, true);
  const awake = prop([0, 1, 0]);
  sim.preparePedContacts([{ ...row, b: awake }]);
  assert.equal(sim.nativeNonCarQuietState(left).doNothing, false);
  assert.equal(left.properties.immovable, false);
  assert.equal(left.motor.sleeping, false);
  assert.equal(sim.nativeNonCarQuietState(right).doNothing, true);
});

test("independent sliding props settle together even beyond fifty simultaneous floor impulses", () => {
  const sim = simulation();
  const line = Array.from({ length: 32 }, (_, i) => {
    const body = prop([-6 + 0.17 * i, 0.051, -1]);
    body.state.velocity.x = 0.035;
    return body;
  });
  // Register backwards. The local scheduler still visits the lowest X first.
  for (const body of [...line].reverse()) sim.addNonCar(body);
  sim.correctionDiagnostics = {};
  sim.step();
  const hits = sim.lastImpacts.filter(
    (r) => r.solverAccepted && r.normalImpulse > 0,
  );
  assert.ok(hits.length > 50);
  for (const b of line) {
    assert.ok(hits.some((r) => r.a === b));
    assert.equal(b.collisionFlags, 1);
    assert.ok(b.state.velocity.x < 0.035);
  }
  assert.equal(sim.correctionDiagnostics.deferredFrictionOverflow, 0);
  assert.equal(sim.correctionDiagnostics.deferredFrictionRows, hits.length);
  for (let i = 0; i < 5; i++) sim.step();
  assert.ok(line.every((b) => sim.nativeNonCarQuietState(b).doNothing));
  const resting = line.at(-1);
  const incoming = prop(resting.state.position.toArray());
  incoming.state.position.x += 0.15;
  incoming.state.position.y += 0.035;
  incoming.state.velocity.x = -2;
  sim.addNonCar(incoming);
  sim.step();
  assert.ok(!sim.nativeNonCarQuietState(resting).doNothing);
  assert.ok(resting.state.velocity.x < 0);
});

test("a tilted box across a finite crest settles after support without bouncing back into the floor", (t) => {
  const root = new Group(),
    geometry = new BufferGeometry(),
    material = new MeshBasicMaterial({ side: DoubleSide });
  // The bottom of the box lies slightly below the crest yet its leading
  // vertices are above the flat face. Gravity contacts the flat first.
  geometry.setAttribute(
    "position",
    new Float32BufferAttribute(
      [0, 0, -1, 0, 0, 1, 1, 0, 1, 0, 0, 1, 0, 0, -1, -1, -0.4, -1],
      3,
    ),
  );
  geometry.userData.sourceFaceFlags = new Uint8Array([0, 0]);
  root.add(new Mesh(geometry, material));
  const sim = new VehicleSimulation(new WorldCollision(root), root);
  t.after(() => {
    sim.dispose();
    geometry.dispose();
    material.dispose();
  });
  const box = prop([0, -0.0002, 0]);
  box.hulls = [
    buildBoxHull(new Vector3(-0.04, 0, -0.02), new Vector3(0.02, 0.1, 0.02)),
  ];
  box.mechanics.infiniteInertia = box.properties.rotationLocked = true;
  box.state.orientation.setFromAxisAngle(new Vector3(0, 0, 1), 0.1);
  box.worldRecovery = false;
  sim.addNonCar(box);
  const advance = sim.advanceWorldContacts;
  let guarded = false,
    reverse = false;
  sim.advanceWorldContacts = function (body, final) {
    const result = advance.call(this, body, final);
    if (final && result.fraction < 1) guarded = true;
    if (
      !final &&
      result.contacts.some((r) => r.sourceType === 0 && r.normal.y < -0.95)
    )
      reverse = true;
    return result;
  };
  sim.correctionDiagnostics = {};
  sim.step();
  assert.ok(reverse, "reverse sweep must actually cross the shared edge");
  assert.ok(guarded, "final trajectory guard must still see that crossing");
  assert.ok(
    sim.lastImpacts.some(
      (r) => r.sourceType === 1 && r.normal.y > 0.95 && r.normalImpulse > 0,
    ),
  );
  assert.ok(
    !sim.lastImpacts.some((r) => r.normal.y < -0.95 && r.normalImpulse > 0),
  );
  assert.equal(sim.correctionDiagnostics.retryRounds, 1);
  assert.ok(box.state.position.y <= 0 && box.state.position.y > -0.0002);
  sim.step();
  assert.ok(box.properties.immovable);
  assert.equal(box.state.velocity.length(), 0);
});
