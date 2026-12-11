import test from "node:test";
import assert from "node:assert/strict";
import { Group, Vector3 } from "three";
import { planPhysicsFrameWindow } from "../src/physics/frame-window.ts";
import {
  createSimulatedCar,
  VehicleSimulation,
} from "../src/physics/simulation.ts";
import { DamageSystem } from "../src/damage.ts";
import { WorldCollision } from "../src/world.ts";
import { originalCar } from "./support/original-car.mjs";

const near = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

test("native16ms windows step ahead and interpolate toward frame end", () => {
  let tick = 0;
  const counts = [],
    alphas = [];
  for (let start = 0; start < 160; start += 16) {
    const window = planPhysicsFrameWindow(tick, start, 16);
    tick = window.lastPhysicsTickMs;
    counts.push(window.steps);
    alphas.push(window.interpolationAlpha);
    assert.equal(window.skippedMs, 0);
  }
  assert.deepEqual(counts, [1, 0, 1, 0, 0, 1, 0, 1, 0, 0]);
  const expected = [0.4, 0.8, 0.2, 0.6, 1, 0.4, 0.8, 0.2, 0.6, 1];
  alphas.forEach((alpha, i) => near(alpha, expected[i]));
  assert.equal(tick, 160);
});

test("newer frame start floors resync and large periods preserve five-step budget", () => {
  const stall = planPhysicsFrameWindow(80, 600, 16);
  assert.equal(stall.stepStartMs, 600);
  assert.equal(stall.skippedMs, 520);
  assert.equal(stall.steps, 1);
  assert.equal(stall.lastPhysicsTickMs, 640);
  near(stall.interpolationAlpha, 0.4);
  for (const period of [600, 1000]) {
    const long = planPhysicsFrameWindow(40, 40, period);
    assert.equal(long.steps, 5);
    assert.equal(long.lastPhysicsTickMs, 240);
    assert.equal(long.interpolationAlpha, 1);
    const next = planPhysicsFrameWindow(
      long.lastPhysicsTickMs,
      40 + period,
      16,
    );
    assert.equal(next.stepStartMs, 40 + period);
    assert.equal(next.skippedMs, period - 200);
    assert.equal(next.steps, 1);
    assert.equal(next.lastPhysicsTickMs, 80 + period);
  }
  const unaligned = planPhysicsFrameWindow(80, 619, 16);
  assert.equal(unaligned.stepStartMs, 600);
  assert.equal(unaligned.lastPhysicsTickMs, 640);
  near(unaligned.interpolationAlpha, 0.875);
});

test("end equality does not step and invalid interpolation uses the latest pose", () => {
  const equal = planPhysicsFrameWindow(40, 24, 16);
  assert.equal(equal.steps, 0);
  assert.equal(equal.interpolationAlpha, 1);
  const earlier = planPhysicsFrameWindow(40, 16, 16);
  assert.equal(earlier.steps, 0);
  near(earlier.interpolationAlpha, 0.8);
  const tooFarAhead = planPhysicsFrameWindow(120, 0, 16);
  assert.equal(tooFarAhead.steps, 0);
  assert.equal(tooFarAhead.interpolationAlpha, 1);
});

test("absolute windows reject invalid ticks, periods and wrap boundaries", () => {
  for (const args of [
    [0, -1, 16],
    [-1, 0, 16],
    [0, 0.5, 16],
    [0, NaN, 16],
    [0, 0, 9],
    [0, 0, 1001],
    [0, 0, 16.5],
    [0, 0xffffffff, 16],
  ])
    assert.throws(() => planPhysicsFrameWindow(...args), /Invalid/);
});

test("simulation elapsed skips discarded intervals and legacy update does not inherit pose debt", () => {
  const scene = new Group();
  const simulation = new VehicleSimulation(new WorldCollision(scene), scene);
  const callbackTimes = [];
  simulation.onBeforeStep = () => callbackTimes.push(simulation.elapsed);
  const first = simulation.updateFrame(600, 16);
  assert.equal(first.steps, 1);
  near(callbackTimes[0], 0.6);
  near(simulation.elapsed, 0.64);
  near(simulation.accumulator, 0.016);
  simulation.update(0.024);
  near(simulation.elapsed, 0.64);
  near(simulation.accumulator, 0.024);
  simulation.update(0.016);
  near(simulation.elapsed, 0.68);
  near(simulation.accumulator, 0);
  const next = simulation.updateFrame(680, 16);
  assert.equal(next.steps, 1);
  near(simulation.elapsed, 0.72);
  near(simulation.accumulator, 0.016);
});

test("original Eagle physics advances only the native window steps across stalls", async (t) => {
  let data;
  try {
    data = await originalCar("EAGLE3");
  } catch (error) {
    if (error.code === "ENOENT") {
      t.skip("Local original Eagle assets absent");
      return;
    }
    throw error;
  }
  const damage = new DamageSystem(data.assets, data.group, data.text);
  await damage.init();
  const scene = new Group();
  const car = createSimulatedCar(
    data.group,
    data.text,
    damage,
    new Vector3(0, 50, 0),
    0,
    true,
  );
  scene.add(car.group);
  const simulation = new VehicleSimulation(new WorldCollision(scene), scene);
  simulation.add(car);
  let expectedVelocity = 0;
  for (const [start, period, steps, tick] of [
    [0, 16, 1, 40],
    [16, 16, 0, 40],
    [600, 16, 1, 640],
    [640, 1000, 5, 840],
    [1640, 16, 1, 1680],
  ]) {
    const result = simulation.updateFrame(start, period);
    assert.equal(result.steps, steps);
    for (let i = 0; i < steps; i++) {
      expectedVelocity -= (10 * 0.04) / 6.9;
      expectedVelocity *=
        1 -
        (Math.abs(expectedVelocity) * 0.04 * 0.0005000000237487257 * 6.9) /
          car.properties.mass;
    }
    near(car.state.velocity.y, expectedVelocity);
    near(simulation.elapsed, tick / 1000);
    assert.equal(simulation.lastImpacts.length, 0);
  }
});

function timedSimulation() {
  const scene = new Group();
  const simulation = new VehicleSimulation(new WorldCollision(scene), scene);
  let cost = 0,
    wall = 0;
  const budget = { maxMs: 40, now: () => wall };
  simulation.onBeforeStep = () => {
    wall += cost;
  };
  return {
    simulation,
    advance(start, period, tickCost, limited = true) {
      cost = tickCost;
      return simulation.updateFrame(
        start,
        period,
        limited ? budget : undefined,
      );
    },
  };
}

test("browser budget keeps cheap catch-up, zero-step windows and unbudgeted callers", () => {
  const { advance } = timedSimulation();
  assert.equal(advance(0, 10, 100).steps, 1);
  assert.equal(advance(10, 10, 100).steps, 0);
  assert.equal(advance(40, 200, 7).steps, 5);
  assert.equal(advance(240, 200, 300, false).steps, 5);
  assert.equal(advance(440, 200, 20).steps, 2);
});

test("early exit publishes the completed tick and finalizes each frame exactly once", () => {
  const { simulation, advance } = timedSimulation();
  const calls = [];
  for (const name of [
    "finishPedFrame",
    "flushOrdinaryCrush",
    "finishCrashFrame",
    "flushSmashEffects",
  ]) {
    const original = simulation[name].bind(simulation);
    simulation[name] = (...args) => {
      calls.push(name);
      return original(...args);
    };
  }
  simulation.onFinishCars = (period) => calls.push(period);
  const finish = simulation.cameraContacts.finish.bind(
    simulation.cameraContacts,
  );
  simulation.cameraContacts.finish = (...args) => {
    calls.push(args);
    finish(...args);
  };
  const frame = advance(0, 179, 796.7);
  assert.equal(frame.steps, 1);
  assert.equal(frame.deferredSteps, 4);
  assert.equal(frame.lastPhysicsTickMs, 40);
  assert.equal(frame.skippedMs, 0);
  near(simulation.elapsed, 0.04);
  near(simulation.accumulator, 0.04);
  assert.deepEqual(calls, [
    [40, 179],
    "finishPedFrame",
    179,
    "flushOrdinaryCrush",
    "finishCrashFrame",
    "flushSmashEffects",
  ]);
  const resumed = advance(179, 16, 2);
  assert.equal(resumed.skippedMs, 120);
  assert.equal(resumed.lastPhysicsTickMs, 200);
  near(resumed.interpolationAlpha, 0.875);
  assert.equal(advance(195, 16, 2).skippedMs, 0);
});

test("a corrected prediction can reuse deferred time without reporting it as lost", () => {
  const { advance } = timedSimulation();
  const first = advance(0, 200, 50);
  assert.equal(first.steps, 1);
  const corrected = advance(40, 40, 3);
  assert.equal(corrected.steps, 1);
  assert.equal(corrected.skippedMs, 0);
  assert.equal(corrected.lastPhysicsTickMs, 80);
});

test("Junkyard-scale costs do not multiply into five blocking steps", () => {
  for (const limited of [false, true]) {
    const { advance } = timedSimulation();
    const frames = [796.7, 914.9, 704.4, 4].map((cost, i) => {
      const result = advance(i * 200, 200, cost, limited);
      return [result.steps, result.skippedMs, result.steps * cost];
    });
    assert.deepEqual(
      frames.map((row) => row[0]),
      limited ? [1, 1, 1, 5] : [5, 5, 5, 5],
    );
    assert.equal(
      frames.reduce((sum, row) => sum + row[1], 0),
      limited ? 480 : 0,
    );
    near(Math.max(...frames.map((row) => row[2])), limited ? 914.9 : 4574.5);
    assert.equal(frames.at(-1)[2], 20);
  }
});

test("replay enforces the recorded catch-up split independently of CPU cost", () => {
  const { simulation } = timedSimulation();
  const live = timedSimulation();
  const expected = live.advance(0, 179, 25);
  assert.equal(expected.steps, 2);
  assert.deepEqual(simulation.updateFrame(0, 179, { steps: 2 }), expected);
  assert.deepEqual(
    simulation.updateFrame(179, 16, { steps: 1 }),
    live.advance(179, 16, 2),
  );
  for (const steps of [0, -1, 0.5, 2]) {
    assert.throws(
      () => simulation.updateFrame(200, 40, { steps }),
      /step count/,
    );
  }
  assert.equal(simulation.elapsed, 0.2);
  assert.equal(simulation.updateFrame(200, 10, { steps: 1 }).steps, 1);
  assert.equal(simulation.updateFrame(210, 10, { steps: 0 }).steps, 0);
});
