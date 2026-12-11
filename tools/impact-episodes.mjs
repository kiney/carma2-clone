// Offline analysis uses the capture's schema, never the current runtime's layout.
const finite = (value) => (Number.isFinite(value) ? value : null);
const nonnegative = (value) =>
  Number.isFinite(value) && value >= 0 ? value : null;
const sum = (values) =>
  values.every((v) => v !== null) ? values.reduce((a, b) => a + b, 0) : null;
const difference = (total, parts) => {
  const used = sum(parts);
  return total !== null && used !== null && total + 0.001 >= used
    ? Math.max(0, total - used)
    : null;
};
const baseName = (name) => (typeof name === "string" ? name.split(":")[0] : "");
const indices = (columns = []) =>
  new Map(columns.map((name, i) => [baseName(name), i]));
function numbers(record) {
  if (record.payload.byteLength % 8) return null;
  return new DataView(
    record.payload.buffer,
    record.payload.byteOffset,
    record.payload.byteLength,
  );
}
function read(view, fields, name, offset = 0) {
  const index = fields.get(name);
  return view &&
    index !== undefined &&
    (offset + index + 1) * 8 <= view.byteLength
    ? finite(view.getFloat64((offset + index) * 8, true))
    : null;
}
function distribution(values) {
  const ordered = values.filter((x) => x !== null).sort((a, b) => a - b);
  const percentile = (p) =>
    ordered.length
      ? ordered[Math.max(0, Math.ceil(ordered.length * p) - 1)]
      : null;
  return {
    samples: ordered.length,
    p50: percentile(0.5),
    p95: percentile(0.95),
    max: ordered.at(-1) ?? null,
  };
}
const OUTSIDE = ["populationMs", "damageMs", "smashMs", "renderMs"];
const COUNTERS = [
  "retryRounds",
  "deferredSteps",
  "crashAttributions",
  "partsCreated",
  "explosionSprites",
  "fragmentsCreated",
];

/** A bounded JSON report. Intervals lead into a frame; step records precede it.
 * Unknown values remain null. Accepted contacts are observed normal responses,
 * and can be a lower bound when the recorder omitted rows. */
export function buildImpactReport(
  metadata,
  records,
  { thresholdMs = 100, maxEpisodes = 20 } = {},
) {
  if (
    !Number.isFinite(thresholdMs) ||
    thresholdMs <= 0 ||
    !Number.isSafeInteger(maxEpisodes) ||
    maxEpisodes < 1 ||
    maxEpisodes > 100
  )
    throw new RangeError("Invalid impact report limits");
  const schemas = metadata?.schemas ?? {};
  const frameFields = indices(
    schemas[2]?.columns ?? (Array.isArray(schemas[2]) ? schemas[2] : []),
  );
  const stateFields = indices(schemas[1]?.header);
  const contactFields = indices(schemas[3]?.header);
  const contactColumns = indices(schemas[3]?.contactColumns);
  const contactWidth = schemas[3]?.contactColumns?.length ?? 0;
  const frames = [];
  let pending = new Map(),
    pendingGeneration = null,
    boundary = "capture-start",
    discardedSteps = 0;
  let orphanContacts = 0,
    invalidRecords = 0;
  let lastCompletedTick = null;
  function reset(reason) {
    discardedSteps += pending.size;
    pending = new Map();
    pendingGeneration = null;
    lastCompletedTick = null;
    boundary = reason;
  }
  for (const record of records) {
    if (record.kind === 5) {
      let event;
      try {
        event = JSON.parse(new TextDecoder().decode(record.payload));
      } catch {
        invalidRecords++;
        reset("invalid-event");
        continue;
      }
      if (["race-load", "pause", "resume"].includes(event?.event))
        reset(event.event);
      continue;
    }
    if (![1, 2, 3].includes(record.kind)) continue;
    const view = numbers(record);
    if (!view) {
      invalidRecords++;
      reset("invalid-record");
      continue;
    }
    const fields =
      record.kind === 1
        ? stateFields
        : record.kind === 2
          ? frameFields
          : contactFields;
    const get = (name) => read(view, fields, name);
    const generation = get("generation");
    if (pendingGeneration !== null && generation !== pendingGeneration)
      reset("generation-change");
    pendingGeneration = generation;
    if (record.kind === 1 || record.kind === 3) {
      const tick = get("tick");
      if (tick === null || generation === null) {
        invalidRecords++;
        continue;
      }
      let step = pending.get(tick);
      if (!step) {
        step = {
          tick,
          timeMs: record.timeMs,
          started: false,
          complete: false,
          failed: false,
          cpuMs: null,
          bodyCount: null,
          acceptedContacts: 0,
          omittedContacts: 0,
        };
        pending.set(tick, step);
      }
      if (record.kind === 1) {
        const phase = get("phase");
        if (phase === 0) step.started = true;
        if (phase === 1 || phase === 2) {
          step.complete = phase === 1;
          step.failed = phase === 2;
          step.cpuMs = nonnegative(get("stepCpuMs"));
          step.bodyCount = sum([
            nonnegative(get("bodyCount")),
            nonnegative(get("omittedBodies")),
          ]);
        }
      } else if (get("phase") === 1) {
        const rows = get("rowCount"),
          omitted = nonnegative(get("omittedRows"));
        const available = contactWidth
          ? Math.max(
              0,
              Math.floor(
                (view.byteLength / 8 - (schemas[3]?.header?.length ?? 0)) /
                  contactWidth,
              ),
            )
          : 0;
        if (
          !Number.isSafeInteger(rows) ||
          rows < 0 ||
          available < rows ||
          !contactColumns.has("solverAccepted")
        ) {
          invalidRecords++;
          step.omittedContacts = null;
        } else {
          for (let i = 0; i < rows; i++)
            if (
              read(
                view,
                contactColumns,
                "solverAccepted",
                schemas[3].header.length + i * contactWidth,
              ) === 1
            )
              step.acceptedContacts++;
          step.omittedContacts = sum([step.omittedContacts, omitted]);
        }
      }
      continue;
    }
    const previous = frames.at(-1);
    const sequence = get("frameSequence");
    let discontinuity = boundary;
    if (previous && previous.generation !== generation)
      discontinuity = "generation-change";
    if (
      previous &&
      previous.generation === generation &&
      sequence !== null &&
      previous.sequence !== null &&
      sequence !== previous.sequence + 1
    )
      discontinuity = "missing-frame";
    if (
      previous &&
      (record.timeMs < previous.timeMs ||
        get("paused") === 1 ||
        previous.paused)
    )
      discontinuity =
        get("paused") === 1 || previous.paused ? "pause" : "time-regression";
    const steps = [...pending.values()]
      .filter((step) => step.timeMs === record.timeMs)
      .sort((a, b) => a.tick - b.tick);
    const unmatched = pending.size - steps.length;
    if (unmatched) {
      discardedSteps += unmatched;
      discontinuity = "missing-frame";
    }
    orphanContacts += steps.filter(
      (s) => !s.started && !s.complete && !s.failed,
    ).length;
    const completed = steps.filter((s) => s.complete);
    const tickGap =
      steps.some((s, i) => i > 0 && s.tick !== steps[i - 1].tick + 1) ||
      (!discontinuity &&
        lastCompletedTick !== null &&
        completed.length &&
        completed[0].tick !== lastCompletedTick + 1);
    const expectedSteps = nonnegative(get("completedSteps"));
    const missingSteps = !!(
      unmatched ||
      !stateFields.has("stepCpuMs") ||
      tickGap ||
      steps.some((s) => !s.started || (!s.complete && !s.failed)) ||
      (expectedSteps !== null && expectedSteps !== completed.length)
    );
    const observedStepCpuMs = stateFields.has("stepCpuMs")
      ? sum(steps.filter((s) => s.complete || s.failed).map((s) => s.cpuMs))
      : null;
    const stepCpuMs = missingSteps ? null : observedStepCpuMs;
    const frameCpuMs = nonnegative(get("frameCpuMs"));
    const responseMs = nonnegative(get("responseMs")),
      guardMs = nonnegative(get("guardMs"));
    const outside = Object.fromEntries(
      OUTSIDE.map((key) => [key, nonnegative(get(key))]),
    );
    const rafIntervalMs = nonnegative(get("intervalMs"));
    const callbackIntervalMs = nonnegative(get("callbackIntervalMs"));
    // The incoming interval contains the *previous* callback's work. Only its
    // remainder can identify new delivery delay; never add interval and wall.
    const continuous = previous && !discontinuity;
    const callbackDeliveryGapMs = continuous
      ? difference(callbackIntervalMs, [previous.frameCpuMs])
      : null;
    const rafDeliveryGapMs = continuous
      ? difference(rafIntervalMs, [previous.frameCpuMs])
      : null;
    const deliveryGapMs =
      callbackDeliveryGapMs === null && rafDeliveryGapMs === null
        ? null
        : Math.max(callbackDeliveryGapMs ?? 0, rafDeliveryGapMs ?? 0);
    const skipped = nonnegative(get("skippedPhysicsMs"));
    const skippedPhysicsDeltaMs = continuous
      ? difference(skipped, [previous.skippedPhysicsMs])
      : null;
    const slowTicks = completed.filter((s) => s.cpuMs >= thresholdMs);
    const signatures = [];
    if (slowTicks.length) signatures.push("slow-tick");
    if (completed.length > 1 && observedStepCpuMs >= thresholdMs)
      signatures.push("multiple-ticks");
    if (outside.renderMs >= thresholdMs) signatures.push("render");
    if (deliveryGapMs >= thresholdMs)
      signatures.push(
        callbackDeliveryGapMs >= thresholdMs
          ? "callback-delivery-gap"
          : "raf-gap",
      );
    if (
      frameCpuMs >= thresholdMs &&
      !signatures.some((s) =>
        ["slow-tick", "multiple-ticks", "render"].includes(s),
      )
    )
      signatures.push("other-frame-work");
    const frame = {
      index: frames.length,
      sequence,
      generation,
      timeMs: finite(record.timeMs),
      discontinuity,
      paused: get("paused") === null ? null : get("paused") === 1,
      rafIntervalMs,
      callbackIntervalMs,
      frameCpuMs,
      callbackDeliveryGapMs,
      rafDeliveryGapMs,
      stepCpuMs,
      observedStepCpuMs,
      responseMs,
      guardMs,
      remainingStepMs: difference(stepCpuMs, [responseMs, guardMs]),
      ...outside,
      unmeasuredOutsideStepMs: difference(frameCpuMs, [stepCpuMs]),
      unknownFrameMs: difference(frameCpuMs, [
        stepCpuMs,
        ...Object.values(outside),
      ]),
      completedSteps: expectedSteps ?? (missingSteps ? null : completed.length),
      observedCompletedSteps: completed.length,
      missingSteps,
      firstTick: completed[0]?.tick ?? null,
      lastTick: completed.at(-1)?.tick ?? null,
      maxTickCpuMs: completed.reduce(
        (max, s) =>
          s.cpuMs === null
            ? max
            : max === null
              ? s.cpuMs
              : Math.max(max, s.cpuMs),
        null,
      ),
      bodyCount: completed.length ? completed.at(-1).bodyCount : null,
      acceptedContacts:
        contactWidth && contactColumns.has("solverAccepted")
          ? steps.reduce((n, s) => n + s.acceptedContacts, 0)
          : null,
      omittedContacts: contactWidth
        ? sum(steps.map((s) => s.omittedContacts))
        : null,
      skippedPhysicsMs: skipped,
      skippedPhysicsDeltaMs,
      ...Object.fromEntries(
        COUNTERS.map((key) => [key, nonnegative(get(key))]),
      ),
      ticks: completed
        .slice(0, 8)
        .map(
          ({ tick, cpuMs, bodyCount, acceptedContacts, omittedContacts }) => ({
            tick,
            cpuMs,
            bodyCount,
            acceptedContacts,
            omittedContacts,
          }),
        ),
      omittedTickDetails: Math.max(0, completed.length - 8),
      signatures,
      abnormal:
        get("paused") !== 1 &&
        (frameCpuMs >= thresholdMs || deliveryGapMs >= thresholdMs),
      severityMs: Math.max(frameCpuMs ?? 0, deliveryGapMs ?? 0),
    };
    frames.push(frame);
    if (discontinuity) lastCompletedTick = null;
    if (completed.length) lastCompletedTick = completed.at(-1).tick;
    pending = new Map();
    boundary = null;
  }
  discardedSteps += pending.size;
  const episodes = [];
  let current;
  const detail = (frame) => {
    if (!frame) return null;
    const { abnormal, severityMs, ...rest } = frame;
    return rest;
  };
  const finish = (following, reason) => {
    if (!current) return;
    const first = frames[current.first],
      last = frames[current.last];
    const recovered = reason === "recovered";
    episodes.push({
      first: detail(first),
      peak: detail(frames[current.peak]),
      preceding: first.discontinuity ? null : detail(frames[current.first - 1]),
      following: detail(following),
      recovery: recovered ? detail(following) : null,
      last: detail(last),
      abnormalFrames: current.count,
      recoveryAfterMs: recovered
        ? difference(following.timeMs, [first.timeMs])
        : null,
      endReason: reason,
      truncated: !recovered,
      signatures: [...current.signatures],
      eventCounters: current.counters,
      skippedPhysicsDeltaMs: current.skipKnown ? current.skipped : null,
      severityMs: frames[current.peak].severityMs,
    });
    current = undefined;
  };
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    if (frame.discontinuity) finish(frame, frame.discontinuity);
    if (!frame.abnormal) {
      finish(
        frame,
        frame.frameCpuMs === null ? "missing-frame-timing" : "recovered",
      );
      continue;
    }
    if (!current)
      current = {
        first: i,
        last: i,
        peak: i,
        count: 0,
        signatures: new Set(),
        counters: Object.fromEntries(COUNTERS.map((key) => [key, 0])),
        skipped: 0,
        skipKnown: true,
      };
    current.last = i;
    current.count++;
    if (frame.severityMs > frames[current.peak].severityMs) current.peak = i;
    for (const signature of frame.signatures) current.signatures.add(signature);
    for (const key of COUNTERS)
      current.counters[key] = sum([current.counters[key], frame[key]]);
    if (frame.skippedPhysicsDeltaMs === null) current.skipKnown = false;
    else current.skipped += frame.skippedPhysicsDeltaMs;
  }
  finish(null, "capture-end");
  // Retain the first episode plus the worst episodes, then show chronological
  // order. A long noisy trace cannot hide a severe incident near its end.
  const ranked = episodes.slice().sort((a, b) => b.severityMs - a.severityMs);
  const selected = new Set(
    episodes.length && maxEpisodes > 1 ? [episodes[0]] : [],
  );
  for (const episode of ranked) {
    if (selected.size >= maxEpisodes) break;
    selected.add(episode);
  }
  const report = {
    report: "impact-stalls",
    thresholdMs,
    summary: {
      frames: frames.length,
      abnormalFrames: frames.filter((f) => f.abnormal).length,
      episodes: episodes.length,
      omittedEpisodes: Math.max(0, episodes.length - selected.size),
      frameCpuMs: distribution(frames.map((f) => f.frameCpuMs)),
      rafIntervalMs: distribution(frames.map((f) => f.rafIntervalMs)),
      callbackIntervalMs: distribution(frames.map((f) => f.callbackIntervalMs)),
      discardedSteps,
      orphanContacts,
      invalidRecords,
    },
    notes: [
      "Incoming gaps subtract the prior callback wall time and are unknown across discontinuities.",
      "responseMs and guardMs are disjoint parts of stepCpuMs. Population, damage, smash and render are outside steps. Render measures CPU submission.",
      "Null means unavailable or inconsistent evidence. Only phase-1 solverAccepted rows count as accepted contacts. Omitted rows can make this a lower bound.",
      "Recovery is the first following continuous frame below threshold. Active time excludes pauses. Missing frames and capture end cannot prove recovery.",
    ],
    episodes: episodes
      .filter((episode) => selected.has(episode))
      .map(({ severityMs, ...episode }) => episode),
  };
  // Millisecond precision is sufficient for a 100 ms detector and avoids
  // unreadable floating-point tails in small local reports.
  return JSON.parse(
    JSON.stringify(report, (_key, value) =>
      typeof value === "number" ? Number(value.toFixed(3)) : value,
    ),
  );
}
