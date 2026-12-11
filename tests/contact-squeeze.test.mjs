import test from "node:test";
import assert from "node:assert/strict";
import { Quaternion, Vector3 } from "three";
import {
  DeferredContactFriction,
  resolveContactGroups,
  pointVelocity,
} from "../src/physics/contact.ts";

const y = (n) => new Vector3(0, n, 0);
function moving(mass, speed) {
  return {
    state: {
      position: y(0),
      orientation: new Quaternion(),
      velocity: y(speed),
      angularVelocity: y(0),
    },
    properties: {
      mass,
      centerOfMass: y(0),
      inertia: new Vector3(1, 1, 1).multiplyScalar(mass),
      worldFriction: 0,
    },
  };
}
const energy = (b) => {
  const w = b.state.angularVelocity
    .clone()
    .applyQuaternion(b.state.orientation.clone().invert());
  return (
    (b.properties.mass * b.state.velocity.lengthSq() +
      w.dot(w.clone().multiply(b.properties.inertia))) /
    2
  );
};
const near = (x, expected) =>
  assert.ok(Math.abs(x - expected) < 1e-7, `${x} instead of ${expected}`);

// A light detached part hits the road while a much heavier body is above it.
// At the upper contact the part is already moving away faster than the car.
// The lower impulse can close that gap again, so both rows must stay live.
for (const upperSpeed of [1, 0, -1]) {
  for (const reversed of [false, true])
    test(`squeezed part with upper speed ${upperSpeed}, reversed ${reversed}, transfers only the required impulse`, () => {
      const part = moving(0.01, -3),
        car = moving(2, upperSpeed);
      part.kind = "pedestrian-bone";
      const floor = { a: part, point: y(-0.02), normal: y(1), sourceType: 1 };
      const upper = {
        a: car,
        b: part,
        point: y(-0.1),
        pointB: y(0.02),
        normal: y(1),
        sourceType: 6,
      };
      const rows = reversed ? [upper, floor] : [floor, upper];
      const initial = energy(part) + energy(car);
      let callbacks = 0;
      const impacts = resolveContactGroups(
        rows,
        0.04,
        [],
        (contacts) => {
          callbacks++;
          near(
            contacts.find((r) => r.b).normalImpulse,
            Math.max(0, -upperSpeed) * 2,
          );
        },
        new DeferredContactFriction(),
      );
      assert.equal(callbacks, 1);
      assert.ok(impacts.every((r) => r.solverAccepted));
      near(impacts.find((r) => r.b).closingSpeed, 0);
      near(
        impacts.find((r) => !r.b).normalImpulse,
        0.03 + Math.max(0, -upperSpeed) * 2,
      );
      near(car.state.velocity.y, Math.max(0, upperSpeed));
      near(part.state.velocity.y, 0);
      assert.ok(energy(part) + energy(car) <= initial);
    });
}

test("opposed rotating edge and road rows cannot launch a part or its neighbor", () => {
  const part = moving(0.008, 0),
    neighbor = moving(1, 0);
  part.kind = "pedestrian-bone";
  part.properties.inertia.setScalar(0.000002);
  part.state.angularVelocity.z = 120;
  const point = new Vector3(-0.03, -0.01, 0);
  const road = { a: part, point, normal: y(1), sourceType: 1 };
  const edge = {
    a: neighbor,
    b: part,
    point: y(0),
    pointB: new Vector3(-0.0301, 0.01, 0),
    normal: y(1),
    sourceType: 5,
  };
  const initial = energy(part);
  const impacts = resolveContactGroups(
    [road, edge],
    0.04,
    [],
    undefined,
    new DeferredContactFriction(),
  );
  assert.ok(impacts[0].normalImpulse > 0);
  assert.ok(energy(part) + energy(neighbor) <= initial + 1e-9);
  const speed = (p) => pointVelocity(part.state, part.properties, p).y;
  assert.ok(speed(point) >= -1e-7);
  assert.ok(neighbor.state.velocity.y - speed(edge.pointB) >= -1e-7);
});
