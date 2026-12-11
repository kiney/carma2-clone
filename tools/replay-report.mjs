import { isDeepStrictEqual } from "node:util";
import { digest } from "./replay-schedule.mjs";

function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const q = (p) => sorted[Math.ceil(p * sorted.length) - 1];
  return {
    samples: sorted.length,
    p50: q(0.5),
    p95: q(0.95),
    p99: q(0.99),
    max: sorted.at(-1),
  };
}

export function summarize(rows) {
  // The interval ending on the first frame began outside this sample.
  const intervals = rows.slice(1).map(({ f }) => f.callbackIntervalMs);
  const sum = (key) => rows.reduce((n, { f }) => n + f[key], 0);
  const callbackMs = distribution(intervals);
  if (!callbackMs || callbackMs.samples !== intervals.length || !callbackMs.p50)
    throw Error("Missing callback timing data");
  return {
    frames: rows.length,
    medianFps: 1000 / callbackMs.p50,
    meanFps: (1000 * intervals.length) / intervals.reduce((a, b) => a + b, 0),
    callbackMs,
    rafMs: distribution(rows.slice(1).map(({ f }) => f.intervalMs)),
    stalls100ms: intervals.filter((ms) => ms >= 100).length,
    ...Object.fromEntries(
      [
        "frameCpuMs",
        "populationMs",
        "responseMs",
        "guardMs",
        "damageMs",
        "smashMs",
        "renderMs",
        "drawCalls",
        "triangles",
      ].map((k) => [k, distribution(rows.map(({ f }) => f[k]))]),
    ),
    bodies: distribution(rows.map((r) => r.after?.count)),
    ...Object.fromEntries(
      [
        "completedSteps",
        "deferredSteps",
        "retryRounds",
        "crashAttributions",
        "partsCreated",
        "explosionSprites",
        "fragmentsCreated",
      ].map((k) => [k, sum(k)]),
    ),
  };
}

export function reportReplay(window, run, inputHash) {
  const { source, schedule, skip, generation, build } = window;
  const { actual, environment } = run;
  if (actual.length !== source.length) throw Error("Replay length mismatch");
  const errors = [];
  for (const [i, r] of actual.entries()) {
    const expected = source[i],
      sample = schedule.samples[i];
    if (
      !r.complete ||
      r.f.completedSteps !== sample.steps ||
      r.f.deferredSteps !== expected.f.deferredSteps ||
      r.after?.tickMs !== expected.after?.tickMs ||
      r.f.gameAdvanced !== Number(!!sample.frame) ||
      r.f.gameTimeMs !== expected.f.gameTimeMs ||
      !isDeepStrictEqual(r.keys, expected.keys)
    )
      throw Error(
        "Replay timing or controls diverged at frame " +
          expected.f.frameSequence,
      );
    if (i >= skip && r.after)
      errors.push(
        Math.hypot(
          ...r.after.pose.slice(0, 3).map((v, j) => v - expected.after.pose[j]),
        ),
      );
  }
  const signatures = actual.map((r) => r.signature);
  return {
    version: 1,
    workload: {
      inputHash,
      scheduleHash: digest(JSON.stringify(schedule)),
      generation,
      track: schedule.track,
      car: schedule.car,
      difficulty: schedule.difficulty,
      firstFrame: source[0].f.frameSequence,
      warmupFrames: skip,
      startMs: source[skip].timeMs,
      endMs: source.at(-1).timeMs,
    },
    environment,
    build: run.build,
    originalBuild: build,
    measured: summarize(actual.slice(skip)),
    original: summarize(source.slice(skip)),
    timeline: actual.slice(skip).map(({ f, after }, i) => ({
      sourceFrame: source[i + skip].f.frameSequence,
      sourceTimeMs: source[i + skip].timeMs,
      sourceCpuMs: source[i + skip].f.frameCpuMs,
      bodies: after?.count,
      ...Object.fromEntries(
        [
          "frameCpuMs",
          "callbackIntervalMs",
          "populationMs",
          "responseMs",
          "guardMs",
          "renderMs",
          "damageMs",
          "smashMs",
          "retryRounds",
          "completedSteps",
          "deferredSteps",
          "crashAttributions",
          "partsCreated",
          "explosionSprites",
          "fragmentsCreated",
          "drawCalls",
        ].map((k) => [k, f[k]]),
      ),
    })),
    originalPositionError: distribution(errors),
    stateHash: digest(signatures.join("")),
    signatures,
  };
}

export function compareReports(base, current) {
  if (
    base.version !== current.version ||
    !isDeepStrictEqual(base.workload, current.workload) ||
    !isDeepStrictEqual(base.environment, current.environment) ||
    base.signatures.length !== current.signatures.length
  )
    throw Error(
      "Incompatible replay, window, population or browser environment",
    );
  const index = current.signatures.findIndex(
    (value, i) => value !== base.signatures[i],
  );
  if (index !== -1)
    return {
      matched: false,
      firstDivergentFrame: current.workload.firstFrame + index,
    };
  const a = base.measured,
    b = current.measured;
  return {
    matched: true,
    baseline: base.build,
    medianFpsDelta: b.medianFps - a.medianFps,
    p95CallbackMsDelta: b.callbackMs.p95 - a.callbackMs.p95,
    p99CallbackMsDelta: b.callbackMs.p99 - a.callbackMs.p99,
    p95FrameCpuMsDelta: b.frameCpuMs.p95 - a.frameCpuMs.p95,
    stalls100msDelta: b.stalls100ms - a.stalls100ms,
  };
}
