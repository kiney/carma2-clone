import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BoundedCaptureRing } from "../src/bug-capture/ring.ts";
import { createCaptureBlob } from "../src/bug-capture/format.ts";
import { runCaptureCli } from "../tools/read-bug-capture.mjs";
import { buildImpactReport } from "../tools/impact-episodes.mjs";

const root = resolve(new URL("..", import.meta.url).pathname);

async function fixture(directory) {
  const ring = new BoundedCaptureRing({
    maxBytes: 128 * 1024,
    reserveBytes: 0,
    maxRecords: 16,
  });
  const numeric = new Uint8Array(16);
  const numericView = new DataView(numeric.buffer);
  numericView.setFloat64(0, 1.25, true);
  numericView.setFloat64(8, -9, true);
  ring.push(100, 1, numeric);
  ring.push(120, 4, new TextEncoder().encode('{"event":"impact"}'));
  const path = join(directory, "sample.c2bug");
  await writeFile(
    path,
    Buffer.from(
      await createCaptureBlob(ring.snapshot(), {
        schemas: { 1: ["x", "y"] },
        label: "tiny",
      }).arrayBuffer(),
    ),
  );
  return path;
}

async function run(args) {
  let stdout = "";
  await runCaptureCli(args, {
    write: (chunk) => {
      stdout += chunk;
    },
  });
  return JSON.parse(stdout);
}

test("prints concise summary and streams decoded JSON records", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "c2bug-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = await fixture(dir);
  const summary = await run([input]);
  assert.equal(summary.recordCount, 2);
  assert.deepEqual(summary.kindCounts, { 1: 1, 4: 1 });
  assert.deepEqual(summary.timeRangeMs, { start: 100, end: 120 });
  assert.equal(summary.metadata.label, "tiny");
  assert.ok(summary.fileBytes > 20);

  const output = join(dir, "decoded.json");
  await run([input, "--json", output]);
  const decoded = JSON.parse(await readFile(output, "utf8"));
  assert.deepEqual(decoded.records[0].payloadValues, [1.25, -9]);
  assert.deepEqual(decoded.records[1].payload, { event: "impact" });
  assert.deepEqual(decoded.metadata.schemas["1"], ["x", "y"]);
});

test("rejects bad arguments and truncated files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "c2bug-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(run([]), /Usage:/);
  await assert.rejects(run(["input.c2bug", "--bad"]), /Usage:/);
  const path = join(dir, "truncated.c2bug");
  await writeFile(path, "C2BUGCAP");
  await assert.rejects(run([path]), /Truncated capture header/);
});

test("exclusive JSON output preserves existing targets and blocks input overwrite", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "c2bug-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = await fixture(dir);
  const originalInput = await readFile(input);
  const existing = join(dir, "existing.json");
  await writeFile(existing, "keep this file");
  await assert.rejects(
    run([input, "--json", existing]),
    /EEXIST|already exists/,
  );
  assert.equal(await readFile(existing, "utf8"), "keep this file");
  await assert.rejects(
    run([input, "--json", input]),
    /EEXIST|cannot overwrite the input/,
  );
  assert.deepEqual(await readFile(input), originalInput);
});

test("preserves non-finite Float64 values as explicit strings in full JSON", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "c2bug-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ring = new BoundedCaptureRing({
    maxBytes: 128 * 1024,
    reserveBytes: 0,
    maxRecords: 16,
  });
  const payload = new Uint8Array(24);
  const values = new DataView(payload.buffer);
  values.setFloat64(0, Number.NaN, true);
  values.setFloat64(8, Number.POSITIVE_INFINITY, true);
  values.setFloat64(16, Number.NEGATIVE_INFINITY, true);
  ring.push(10, 1, payload);
  const input = join(dir, "nonfinite.c2bug");
  await writeFile(
    input,
    Buffer.from(await createCaptureBlob(ring.snapshot(), {}).arrayBuffer()),
  );
  const output = join(dir, "nonfinite.json");
  await run([input, "--json", output]);
  const decoded = JSON.parse(await readFile(output, "utf8"));
  assert.deepEqual(decoded.records[0].payloadValues, [
    "NaN",
    "Infinity",
    "-Infinity",
  ]);
});

test("blocks output traversal into repository sources and original assets", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "c2bug-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = await fixture(dir);
  const sourceTarget = join(root, "src", "forbidden-bug-capture.json");
  await assert.rejects(
    run([input, "--json", sourceTarget]),
    /must be under \/tmp or the repository artifacts/,
  );
  const originalTarget = join(
    root,
    "carma2_orig",
    "forbidden-bug-capture.json",
  );
  // Original data is deliberately absent from CI. Missing parents are rejected
  // before scope validation; an installed directory must reach the scope guard.
  const originalDirectoryExists = await stat(join(root, "carma2_orig")).then(
    (entry) => entry.isDirectory(),
    (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
  await assert.rejects(
    run([input, "--json", originalTarget]),
    originalDirectoryExists
      ? /must be under \/tmp or the repository artifacts/
      : /Output directory must already exist/,
  );
});

test("rejects missing output directories without creating them", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "c2bug-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = await fixture(dir);
  const missingDirectory = join(dir, "absent");
  await assert.rejects(
    run([input, "--json", join(missingDirectory, "decoded.json")]),
    /Output directory must already exist/,
  );
  await assert.rejects(stat(missingDirectory), { code: "ENOENT" });
});

// Keep these schemas independent of the runtime so appended columns cannot
// silently turn the legacy-format test into a test of the new format.
const oldFrameColumns = [
  "generation",
  "gameTimeMs",
  "framePeriodMs",
  "intervalMs",
  "frameCpuMs",
  "paused",
  "fps",
  "drawCalls",
  "triangles",
  "skippedPhysicsMs",
  "cameraX",
  "cameraY",
  "cameraZ",
  "nativeRandomState",
];
const newFrameColumns = [
  ...oldFrameColumns,
  "frameSequence",
  "callbackIntervalMs",
  "populationMs",
  "responseMs",
  "retryRounds",
  "guardMs",
  "damageMs",
  "smashMs",
  "renderMs",
  "deferredSteps",
  "crashAttributions",
  "partsCreated",
  "explosionSprites",
  "fragmentsCreated",
  "completedSteps",
];
const stateHeader = [
  "generation",
  "tick",
  "phase:0=before,1=after,2=failed",
  "physicsSeconds",
  "nativeRandomState",
  "stepCpuMs",
  "bodyCount",
  "omittedBodies",
];
const contactHeader = [
  "generation",
  "tick",
  "physicsSeconds",
  "phase:0=candidate,1=response",
  "callbackAccepted",
  "rowCount",
  "omittedRows",
];
const syntheticMetadata = (legacy = false) => ({
  version: 1,
  schemas: {
    1: { header: stateHeader, bodyColumns: [] },
    2: { columns: legacy ? oldFrameColumns : newFrameColumns },
    3: { header: contactHeader, contactColumns: ["solverAccepted"] },
  },
});
function numericRecord(kind, timeMs, columns, fields) {
  const payload = new Uint8Array(columns.length * 8);
  const view = new DataView(payload.buffer);
  columns.forEach((column, i) =>
    view.setFloat64(i * 8, fields[column.split(":")[0]] ?? Number.NaN, true),
  );
  return { kind, timeMs, payload };
}
function syntheticFrame(timeMs, fields = {}, legacy = false) {
  return numericRecord(2, timeMs, legacy ? oldFrameColumns : newFrameColumns, {
    generation: 1,
    gameTimeMs: timeMs,
    framePeriodMs: 16,
    intervalMs: 16,
    frameCpuMs: 10,
    paused: 0,
    skippedPhysicsMs: 0,
    callbackIntervalMs: 16,
    frameSequence: 1,
    populationMs: 0,
    responseMs: 0,
    guardMs: 0,
    damageMs: 0,
    smashMs: 0,
    renderMs: 0,
    retryRounds: 0,
    deferredSteps: 0,
    crashAttributions: 0,
    partsCreated: 0,
    explosionSprites: 0,
    fragmentsCreated: 0,
    completedSteps: 0,
    ...fields,
  });
}
function syntheticStep(timeMs, tick, cpuMs, fields = {}) {
  const values = {
    generation: 1,
    tick,
    bodyCount: 3,
    omittedBodies: 1,
    stepCpuMs: cpuMs,
    ...fields,
  };
  return [
    numericRecord(1, timeMs, stateHeader, { ...values, phase: 0 }),
    numericRecord(1, timeMs, stateHeader, { ...values, phase: 1 }),
  ];
}
const syntheticEvent = (timeMs, event) => ({
  kind: 5,
  timeMs,
  payload: new TextEncoder().encode(JSON.stringify({ event })),
});
test("stall report identifies a first long tick, accounting subsets and once-only accepted contacts", () => {
  const response = numericRecord(
    3,
    40,
    [...contactHeader, "row0", "row1", "row2"],
    {
      generation: 1,
      tick: 1836,
      phase: 1,
      rowCount: 3,
      omittedRows: 2,
      callbackAccepted: 0,
      row0: 1,
      row1: 0,
      row2: -1,
    },
  );
  const candidate = { ...response, payload: response.payload.slice() };
  new DataView(candidate.payload.buffer).setFloat64(3 * 8, 0, true);
  const report = buildImpactReport(syntheticMetadata(), [
    syntheticFrame(0),
    ...syntheticStep(40, 1836, 140),
    candidate,
    response,
    syntheticFrame(40, {
      frameSequence: 2,
      frameCpuMs: 180,
      completedSteps: 1,
      responseMs: 50,
      guardMs: 10,
      populationMs: 4,
      damageMs: 5,
      smashMs: 6,
      renderMs: 15,
      retryRounds: 3,
      crashAttributions: 1,
      partsCreated: 2,
      explosionSprites: 3,
      fragmentsCreated: 4,
      skippedPhysicsMs: 40,
    }),
    syntheticFrame(230, {
      frameSequence: 3,
      intervalMs: 190,
      callbackIntervalMs: 190,
      skippedPhysicsMs: 40,
    }),
  ]);
  assert.equal(report.summary.episodes, 1);
  const episode = report.episodes[0];
  assert.equal(episode.first.firstTick, 1836);
  assert.equal(episode.first.bodyCount, 4);
  assert.equal(episode.first.acceptedContacts, 1);
  assert.equal(episode.first.omittedContacts, 2);
  assert.equal(episode.first.stepCpuMs, 140);
  assert.equal(episode.first.remainingStepMs, 80);
  assert.equal(episode.first.unknownFrameMs, 10);
  assert.equal(episode.first.skippedPhysicsDeltaMs, 40);
  assert.equal(episode.first.retryRounds, 3);
  assert.equal(episode.eventCounters.explosionSprites, 3);
  assert.equal(episode.eventCounters.fragmentsCreated, 4);
  assert.deepEqual(episode.signatures, ["slow-tick"]);
  assert.equal(episode.recovery.sequence, 3);
  assert.equal(episode.recovery.callbackDeliveryGapMs, 10);
  assert.equal(episode.abnormalFrames, 1);
  assert.equal(episode.recoveryAfterMs, 190);
});

test("stall report distinguishes five cheap catch-up ticks, rendering and delivery", () => {
  const cases = [
    {
      steps: [30, 30, 30, 30, 30],
      wall: 160,
      render: 0,
      signatures: ["multiple-ticks"],
    },
    { steps: [5], wall: 220, render: 200, signatures: ["render"] },
    {
      steps: [],
      wall: 10,
      render: 0,
      interval: 500,
      signatures: ["callback-delivery-gap"],
    },
  ];
  for (const sample of cases) {
    const report = buildImpactReport(syntheticMetadata(), [
      syntheticFrame(0),
      ...sample.steps.flatMap((cpu, i) => syntheticStep(40, i + 1, cpu)),
      syntheticFrame(40, {
        frameSequence: 2,
        completedSteps: sample.steps.length,
        frameCpuMs: sample.wall,
        renderMs: sample.render,
        intervalMs: sample.interval ?? 16,
        callbackIntervalMs: sample.interval ?? 16,
      }),
      syntheticFrame(300, {
        frameSequence: 3,
        intervalMs: sample.wall + 16,
        callbackIntervalMs: sample.wall + 16,
      }),
    ]);
    assert.deepEqual(report.episodes[0].signatures, sample.signatures);
    assert.equal(report.episodes[0].abnormalFrames, 1);
    assert.equal(report.episodes[0].endReason, "recovered");
  }
});

test("old version-1 schemas attribute tick 1836 and preserve unknown phases", () => {
  const report = buildImpactReport(syntheticMetadata(true), [
    syntheticFrame(0, {}, true),
    ...syntheticStep(40, 1836, 796.7),
    syntheticFrame(40, { frameCpuMs: 811.9 }, true),
    ...[900, 900, 900, 900, 900].flatMap((cpu, i) =>
      syntheticStep(860, 1837 + i, cpu),
    ),
    syntheticFrame(
      860,
      { frameCpuMs: 4761, intervalMs: 820, skippedPhysicsMs: 760 },
      true,
    ),
  ]);
  const episode = report.episodes[0];
  assert.equal(episode.first.firstTick, 1836);
  assert.equal(episode.peak.firstTick, 1837);
  assert.equal(episode.peak.completedSteps, 5);
  assert.equal(episode.endReason, "capture-end");
  assert.equal(episode.truncated, true);
  assert.equal(episode.recovery, null);
  assert.equal(episode.first.callbackIntervalMs, null);
  assert.equal(episode.first.responseMs, null);
  assert.equal(episode.first.renderMs, null);
  assert.equal(episode.first.unknownFrameMs, null);
  assert.ok(Math.abs(episode.first.unmeasuredOutsideStepMs - 15.2) < 1e-8);
});

test("pause, reload and sequence gaps cannot establish delivery delays or recovery", () => {
  for (const [event, generation, sequence, reason] of [
    ["pause", 1, 3, "pause"],
    ["resume", 1, 3, "resume"],
    ["race-load", 2, 1, "generation-change"],
    [null, 1, 5, "missing-frame"],
  ]) {
    const report = buildImpactReport(syntheticMetadata(), [
      syntheticFrame(0),
      syntheticFrame(40, { frameSequence: 2, frameCpuMs: 150 }),
      ...(event ? [syntheticEvent(40, event)] : []),
      syntheticFrame(1000, {
        generation,
        frameSequence: sequence,
        intervalMs: 960,
        callbackIntervalMs: 960,
      }),
    ]);
    assert.equal(report.summary.episodes, 1);
    const episode = report.episodes[0];
    assert.equal(episode.endReason, reason);
    assert.equal(episode.recovery, null);
    assert.equal(episode.following.callbackDeliveryGapMs, null);
    assert.equal(episode.following.skippedPhysicsDeltaMs, null);
  }
});

test("missing steps, orphaned frames, nonfinite fields and inconsistent timings remain unknown", () => {
  const report = buildImpactReport(syntheticMetadata(), [
    syntheticFrame(0),
    syntheticStep(40, 1, 120)[1], // Missing before-state; observed CPU remains useful.
    syntheticFrame(40, {
      frameSequence: 2,
      frameCpuMs: 150,
      completedSteps: 2,
      responseMs: Number.NaN,
    }),
    ...syntheticStep(200, 2, 120), // A missing frame must not reassign this tick.
    syntheticFrame(400, {
      frameSequence: 4,
      frameCpuMs: 130,
      completedSteps: 1,
    }),
  ]);
  assert.equal(report.summary.discardedSteps, 1);
  const first = report.episodes[0].first;
  assert.equal(first.observedCompletedSteps, 1);
  assert.equal(first.stepCpuMs, null);
  assert.equal(first.observedStepCpuMs, 120);
  assert.equal(first.remainingStepMs, null);
  assert.equal(first.unknownFrameMs, null);
  assert.equal(report.episodes[1].first.firstTick, null);
  assert.equal(report.episodes[1].first.missingSteps, true);
  const impossible = buildImpactReport(syntheticMetadata(), [
    syntheticFrame(0),
    ...syntheticStep(40, 1, 120),
    syntheticFrame(40, {
      frameSequence: 2,
      frameCpuMs: 110,
      completedSteps: 1,
      responseMs: 90,
      guardMs: 90,
    }),
  ]).episodes[0].first;
  assert.equal(impossible.remainingStepMs, null);
  assert.equal(impossible.unknownFrameMs, null);
  assert.equal(impossible.unmeasuredOutsideStepMs, null);
  assert.equal(
    buildImpactReport({}, [syntheticFrame(0, { frameCpuMs: 150 })]).summary
      .frames,
    1,
  );
});

test("bounded reports retain first and worst episodes and respect the 100 ms boundary", () => {
  const records = [syntheticFrame(0)];
  for (let i = 0; i < 6; i++) {
    records.push(
      syntheticFrame(i * 1000 + 40, {
        frameSequence: i * 2 + 2,
        frameCpuMs: i === 5 ? 500 : 100 + i,
      }),
    );
    records.push(syntheticFrame(i * 1000 + 600, { frameSequence: i * 2 + 3 }));
  }
  const report = buildImpactReport(syntheticMetadata(), records, {
    maxEpisodes: 2,
  });
  assert.equal(report.summary.episodes, 6);
  assert.equal(report.summary.omittedEpisodes, 4);
  assert.equal(report.episodes[0].first.frameCpuMs, 100);
  assert.equal(report.episodes[1].peak.frameCpuMs, 500);
  assert.equal(
    buildImpactReport(syntheticMetadata(), records, { maxEpisodes: 1 })
      .episodes[0].peak.frameCpuMs,
    500,
  );
  assert.throws(
    () => buildImpactReport({}, [], { maxEpisodes: 101 }),
    /Invalid/,
  );
});

test("--stalls emits one JSON report while optional full JSON still streams", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "c2bug-stalls-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = await fixture(dir);
  const output = join(dir, "full.json");
  const report = await run([input, "--stalls", "--json", output]);
  assert.equal(report.report, "impact-stalls");
  assert.equal(report.summary.frames, 0);
  assert.equal(JSON.parse(await readFile(output, "utf8")).records.length, 2);
  await assert.rejects(run([input, "--stalls", "--stalls"]), /Usage:/);
});

test("unknown frame time cannot establish recovery and missing ticks survive zero-step frames", () => {
  const report = buildImpactReport(syntheticMetadata(), [
    syntheticFrame(0),
    ...syntheticStep(40, 1, 120),
    syntheticFrame(40, {
      frameSequence: 2,
      frameCpuMs: 150,
      completedSteps: 1,
    }),
    syntheticFrame(200, { frameSequence: 3, frameCpuMs: Number.NaN }),
    ...syntheticStep(240, 3, 120),
    syntheticFrame(240, {
      frameSequence: 4,
      frameCpuMs: 150,
      completedSteps: 1,
    }),
  ]);
  assert.equal(report.episodes[0].endReason, "missing-frame-timing");
  assert.equal(report.episodes[0].recovery, null);
  assert.equal(report.episodes[1].first.missingSteps, true);
  assert.equal(report.episodes[1].first.stepCpuMs, null);
});

test("RAF timestamp gaps and callback delivery gaps remain independently visible", () => {
  const report = buildImpactReport(syntheticMetadata(), [
    syntheticFrame(0),
    syntheticFrame(40, {
      frameSequence: 2,
      intervalMs: 500,
      callbackIntervalMs: 16,
    }),
  ]);
  assert.deepEqual(report.episodes[0].signatures, ["raf-gap"]);
  assert.equal(report.episodes[0].first.rafDeliveryGapMs, 490);
  assert.equal(report.episodes[0].first.callbackDeliveryGapMs, 6);
});
