import { createHash } from "node:crypto";
import {
  planPhysicsFrameWindow,
  PHYSICS_WINDOW_MAX_STEPS,
  PHYSICS_WINDOW_STEP_MS,
} from "../src/physics/frame-window.ts";

export const digest = (data) => createHash("sha256").update(data).digest("hex");
const driving = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
  "ShiftLeft",
  "Space",
  "KeyE",
  "KeyR",
  "KeyF",
  "Tab",
  "KeyC",
  "KeyM",
]);
const poseFields = "px py pz qx qy qz qw vx vy vz wx wy wz".split(" ");
const decoder = new TextDecoder("utf-8", { fatal: true });
function fields(names) {
  if (!Array.isArray(names) || !names.length || names.length > 256)
    throw Error("Missing or invalid capture schema");
  return names.map((name) => name.split(":")[0]);
}
function row(values, columns, offset = 0) {
  return Object.fromEntries(
    columns.map((name, i) => [name, values[offset + i]]),
  );
}
function check(condition, message) {
  if (!condition) throw Error(message);
}

// Consume events and states in insertion order. Keyboard events carry the
// preceding RAF timestamp, so a timestamp sort can shift controls by one frame.
export function readDrive({ metadata, records }, fingerprint = false) {
  check(
    metadata.type === "carma-bug-capture" && metadata.version === 1,
    "Expected a v1 playtest capture",
  );
  const schemas = metadata.schemas;
  const header = fields(schemas[1].header),
    body = fields(schemas[1].bodyColumns);
  const columns = fields(schemas[2].columns);
  const frames = [],
    contexts = new Map(),
    held = new Set(),
    loadSeeds = new Map();
  const names = new Map(
    (metadata.directory ?? [])
      .filter((x) => x.kind === "car")
      .map((x) => [x.id, x.name]),
  );
  let events = [],
    before,
    after,
    pendingTick,
    paired = true,
    completed = 0,
    hash,
    playerId,
    generation,
    knownKeys = false;
  function changeGeneration(next) {
    check(Number.isSafeInteger(next) && next >= 0, "Invalid race generation");
    if (generation === next) return;
    generation = next;
    held.clear();
    knownKeys = false;
    events = [];
    playerId = before = after = hash = undefined;
    pendingTick = undefined;
    paired = true;
    completed = 0;
  }
  for (const { kind, timeMs, payload } of records) {
    if (kind === 4 || kind === 5) {
      const {
        generation: next,
        context,
        event,
        details,
      } = JSON.parse(decoder.decode(payload));
      changeGeneration(next);
      if (
        event === "race-load" &&
        Number.isSafeInteger(context?.nativeRandomState)
      )
        loadSeeds.set(next, context.nativeRandomState);
      if (context) {
        contexts.set(next, context);
        // A rolling capture can begin mid-keypress. A periodic context tells
        // us the held keys for subsequent frames, not preceding frames.
        if (Array.isArray(context.keys)) {
          held.clear();
          for (const key of context.keys) if (driving.has(key)) held.add(key);
          knownKeys = true;
          // endFrame writes this context immediately after the matching
          // frame. It includes held keys restored without a new key edge.
          const last = frames.at(-1);
          if (
            kind === 4 &&
            last?.timeMs === timeMs &&
            last.f.generation === next
          )
            last.keys = [...held];
        }
      }
      if (event === "pause" || event === "resume" || event === "race-load") {
        held.clear();
        knownKeys = true;
        events = [];
      } else if (
        driving.has(details?.code) &&
        (event === "key-down" || event === "key-up")
      ) {
        const down = event === "key-down";
        if (down) held.add(details.code);
        else held.delete(details.code);
        events.push([details.code, down]);
      }
      continue;
    }
    if (
      kind !== 1 &&
      kind !== 2 &&
      !(fingerprint && (kind === 3 || kind === 7))
    )
      continue;
    check(payload.length % 8 === 0, "Invalid numeric record");
    const values = new Float64Array(
      payload.buffer,
      payload.byteOffset,
      payload.byteLength / 8,
    );
    if (kind === 1) {
      const h = row(values, header);
      changeGeneration(h.generation);
      check(Number.isSafeInteger(h.tick), "Missing physics tick");
      check(h.phase === 0 || h.phase === 1, "Failed physics step in recording");
      check(
        Number.isInteger(h.bodyCount) &&
          h.bodyCount > 0 &&
          values.length === header.length + body.length * h.bodyCount,
        "Incomplete body record",
      );
      // VehicleSimulation.allBodies() starts with the human car.
      const car = row(values, body, header.length);
      playerId ??= car.id;
      const pose = poseFields.map((name) => car[name]);
      check(
        car.kind === 1 &&
          car.id === playerId &&
          pose.every(Number.isFinite) &&
          Math.abs(Math.hypot(...pose.slice(3, 7)) - 1) < 0.001 &&
          Number.isFinite(h.physicsSeconds),
        "Missing or invalid player state",
      );
      const rivals = [];
      for (let i = 1; i < h.bodyCount; i++) {
        const offset = header.length + i * body.length;
        if (values[offset + body.indexOf("kind")] !== 1) break;
        const other = row(values, body, offset);
        const otherPose = poseFields.map((name) => other[name]);
        check(
          otherPose.every(Number.isFinite) &&
            Math.abs(Math.hypot(...otherPose.slice(3, 7)) - 1) < 0.001,
          "Invalid opponent pose",
        );
        rivals.push({ name: names.get(other.id), pose: otherPose });
      }
      const state = {
        pose,
        rivals,
        tickMs: Math.round(h.physicsSeconds * 1000),
        count: h.bodyCount,
      };
      if (!h.phase) {
        if (pendingTick !== undefined) paired = false;
        pendingTick = h.tick;
        before ??= state;
      } else {
        if (h.tick !== pendingTick) paired = false;
        pendingTick = undefined;
        completed++;
        after = state;
        if (fingerprint) {
          check(!h.omittedBodies, "Replay recorder omitted bodies");
          // Exclude the measured step duration from the state fingerprint.
          const cpu = header.indexOf("stepCpuMs") * 8;
          check(cpu >= 0, "Missing step CPU field");
          hash ??= createHash("sha256");
          hash
            .update(payload.subarray(0, cpu))
            .update(payload.subarray(cpu + 8));
        }
      }
    } else if (kind === 2) {
      check(values.length === columns.length, "Incomplete frame record");
      const f = row(values, columns);
      changeGeneration(f.generation);
      check(
        Number.isSafeInteger(f.frameSequence) &&
          Number.isInteger(f.completedSteps) &&
          f.completedSteps >= 0 &&
          f.completedSteps <= PHYSICS_WINDOW_MAX_STEPS &&
          Number.isSafeInteger(f.gameTimeMs) &&
          Number.isSafeInteger(f.nativeRandomState) &&
          Number.isFinite(f.frameCpuMs),
        "Missing or invalid frame counters",
      );
      if (fingerprint) {
        hash ??= createHash("sha256");
        hash.update(
          JSON.stringify([
            f.gameTimeMs,
            f.completedSteps,
            f.nativeRandomState,
            f.cameraX,
            f.cameraY,
            f.cameraZ,
            f.fragmentsCreated,
            f.explosionSprites,
          ]),
        );
      }
      frames.push({
        timeMs,
        f,
        events,
        keys: knownKeys ? [...held] : null,
        before,
        after,
        complete:
          paired && pendingTick === undefined && completed === f.completedSteps,
        signature: hash?.digest("hex"),
      });
      before = after = hash = undefined;
      pendingTick = undefined;
      paired = true;
      completed = 0;
      events = [];
    } else {
      hash ??= createHash("sha256");
      hash.update(payload);
    }
  }
  check(frames.length > 0, "No driving frames in capture");
  return { frames, contexts, loadSeeds };
}

export function selectWindow(drive, { start, seconds = 2, warmup = 0.5 } = {}) {
  const { frames, contexts } = drive;
  check(
    (start === undefined || (Number.isFinite(start) && start >= 0)) &&
      seconds >= 0.25 &&
      seconds <= 180 &&
      warmup >= 0 &&
      warmup <= 5,
    "Invalid replay window",
  );
  const end = frames.at(-1).timeMs;
  const from = Math.max(
    frames[0].timeMs,
    start === undefined
      ? end - seconds * 1000
      : frames[0].timeMs + start * 1000,
  );
  const to = start === undefined ? end + 1 : from + seconds * 1000;
  const first = frames.findIndex((x) => x.timeMs >= from);
  check(first >= 0, "Requested window begins after the recording");
  let begin = first;
  const generation = frames[first].f.generation;
  while (
    begin > 0 &&
    frames[begin - 1].timeMs >= from - warmup * 1000 &&
    frames[begin - 1].f.generation === generation &&
    Number.isFinite(frames[begin].f.callbackIntervalMs)
  )
    begin--;
  let stop = first;
  while (stop < frames.length && frames[stop].timeMs < to) stop++;
  check(stop - first >= 3, "Too few measured frames");
  const segment = frames.slice(begin, stop);
  const context = contexts.get(generation);
  check(
    context &&
      [context.car, context.track].every(
        (v) => typeof v === "string" && v.length > 0 && v.length < 1024,
      ) &&
      [0, 1, 2].includes(context.difficulty),
    "Missing race context",
  );
  const { track, car, difficulty } = context;
  const prev =
    frames[begin - 1]?.f.generation === generation
      ? frames[begin - 1]
      : undefined;
  let prior = prev;
  let anchor;
  for (
    let i = begin - 1;
    i >= 0 && frames[i].f.generation === generation;
    i--
  ) {
    if (frames[i].after) {
      anchor = frames[i].after;
      break;
    }
  }
  anchor ??= segment.find((x) => x.before)?.before;
  check(
    anchor && segment.some((x) => x.after),
    "No player physics in replay window",
  );
  check(
    segment[0].keys,
    "Held keys unknown at window start. Start after the first context sample.",
  );
  let tick = anchor.tickMs;
  const samples = segment.map(({ f, events, complete, before, after }, i) => {
    check(
      complete &&
        !f.paused &&
        f.generation === generation &&
        (!i ||
          (prior.f.frameSequence + 1 === f.frameSequence &&
            Number.isFinite(f.callbackIntervalMs))),
      "Incomplete window or pause/race boundary at frame " + f.frameSequence,
    );
    const previous = prior?.f;
    const steps = f.completedSteps;
    const advanced =
      f.gameAdvanced ??
      (steps > 0 ||
        f.gameTimeMs !== (previous?.gameTimeMs ?? 0) ||
        (previous && f.framePeriodMs !== previous.framePeriodMs) ||
        f.populationMs > 0);
    const frame = advanced
      ? {
          startMs: f.gameTimeMs - f.framePeriodMs,
          endMs: f.gameTimeMs,
          periodMs: f.framePeriodMs,
          cameraPeriodMs: f.framePeriodMs,
          totalTimeMs: f.gameTimeMs,
          clockDeltaMs: f.gameTimeMs - (previous?.gameTimeMs ?? 0),
        }
      : null;
    if (frame) {
      const plan = planPhysicsFrameWindow(tick, frame.startMs, frame.periodMs);
      check(
        plan.steps === steps + f.deferredSteps &&
          (!steps ||
            (before.tickMs === plan.stepStartMs &&
              after.tickMs ===
                plan.stepStartMs + steps * PHYSICS_WINDOW_STEP_MS)),
        "Inconsistent step schedule at frame " + f.frameSequence,
      );
      tick = after?.tickMs ?? tick;
    } else check(!steps, "Render-only callback includes physics");
    prior = segment[i];
    return { frame, steps, events };
  });
  const initialKeys =
    prev && Number.isFinite(segment[0].f.callbackIntervalMs) ? prev.keys : [];
  check(initialKeys, "Initial control state is missing");
  const schedule = {
    track,
    car,
    difficulty,
    initialKeys,
    anchor,
    loadSeed: drive.loadSeeds.get(generation),
    camera: ["cameraX", "cameraY", "cameraZ"].map(
      (k) => (prev?.f ?? segment[0].f)[k],
    ),
    seed: prev?.f.nativeRandomState ?? 1,
    initialTime: prev?.f.gameTimeMs ?? 0,
    samples,
  };
  check(schedule.camera.every(Number.isFinite), "Invalid camera position");
  return {
    schedule,
    source: segment,
    skip: first - begin,
    build: context.build,
    generation,
  };
}
