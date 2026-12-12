import test from "node:test";
import assert from "node:assert/strict";
import { timberWreckFixture } from "./support/timber-wreck.mjs";

// This regression uses ignored local diagnostic geometry and the configured
// original installation. It reconstructs a three-body contact problem, not a
// whole-race replay. No capture coordinates or original geometry are committed.
test("PERF-47: captured TIMBER coupe and hinged doors settle without exhausting alternating world responses", async (t) => {
  let fixture;
  try {
    fixture = await timberWreckFixture();
  } catch (error) {
    if (
      error.code === "ENOENT" ||
      /Original installation/.test(String(error))
    ) {
      t.skip("Local TIMBER bug capture or original installation unavailable");
      return;
    }
    throw error;
  }
  const { simulation, car, bodies } = fixture;
  const initial = bodies.map((body) => ({
    position: body.state.position.clone(),
    orientation: body.state.orientation.clone(),
    mass: body.properties.mass,
    inertia: body.properties.inertia.clone(),
    vertices: body.hulls.flatMap((h) => h.vertices).map((v) => v.toArray()),
  }));
  const attempts = [];
  let currentAttempts = 0;
  simulation.onLocalResponseTrace = (event) => {
    if (event.phase === "collection") currentAttempts++;
  };
  try {
    assert.equal(bodies.length, 3);
    assert.equal(car.group.name.toLowerCase(), "coupe");
    assert.deepEqual(
      bodies.slice(1).map((body) => body.actor.name.toLowerCase()),
      ["ldoor01", "rdoor01"],
    );
    for (const body of bodies.slice(1)) {
      assert.equal(body.joint.type, "hinge");
      assert.equal(body.joint.parent, car);
      assert.equal(body.joint.child, body);
      assert.equal(
        body.worldRecovery,
        true,
        "retained door recovery is necessary to reproduce the stationary 30-attempt cycle",
      );
    }
    // Eight fixed ticks (0.32 s) suffice for the original diagnostic edge
    // intervention to settle this hierarchy. Do not make a timing benchmark.
    for (let tick = 0; tick < 8; tick++) {
      currentAttempts = 0;
      simulation.step();
      attempts.push(currentAttempts);
      for (let i = 0; i < bodies.length; i++) {
        const body = bodies[i],
          reference = initial[i];
        const values = [
          ...body.state.position.toArray(),
          ...body.state.orientation.toArray(),
          ...body.state.velocity.toArray(),
          ...body.state.angularVelocity.toArray(),
        ];
        assert.ok(
          values.every(Number.isFinite),
          `body ${i} tick ${tick}: nonfinite motion`,
        );
        assert.ok(
          Math.abs(body.state.orientation.lengthSq() - 1) < 1e-8,
          `body ${i}: nonunit orientation`,
        );
        assert.ok(
          body.state.position.distanceTo(reference.position) < 0.002,
          `body ${i}: stationary wreck displaced too far`,
        );
        assert.ok(
          body.state.orientation.angleTo(reference.orientation) < 0.02,
          `body ${i}: stationary wreck rotated too far`,
        );
        assert.ok(
          body.state.velocity.length() < 0.1,
          `body ${i}: spurious linear launch`,
        );
        assert.ok(
          body.state.angularVelocity.length() < 1,
          `body ${i}: spurious angular launch`,
        );
        assert.equal(body.properties.mass, reference.mass);
        assert.deepEqual(body.properties.inertia, reference.inertia);
        assert.deepEqual(
          body.hulls.flatMap((h) => h.vertices).map((v) => v.toArray()),
          reference.vertices,
          "support correction must preserve the captured crush geometry",
        );
      }
      assert.deepEqual(
        simulation.debris,
        bodies.slice(1),
        "doors must remain physical hinged bodies",
      );
    }
    t.diagnostic(`Local collection attempts per tick: ${attempts.join(", ")}`);
    assert.ok(
      Math.max(...attempts) <= 8,
      `alternating responses exceed the bounded settling workload: ${attempts.join(", ")}`,
    );
    assert.ok(
      bodies.every((body) => body.properties.immovable),
      "all three bodies must reach hierarchy sleep",
    );
    for (const body of bodies) {
      assert.equal(body.state.velocity.lengthSq(), 0);
      assert.equal(body.state.angularVelocity.lengthSq(), 0);
    }
    assert.deepEqual(
      attempts.slice(-3),
      [0, 0, 0],
      "settled hierarchy must stop world response collection",
    );
  } finally {
    fixture.dispose();
  }
});
