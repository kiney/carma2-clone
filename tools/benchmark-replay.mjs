import { parseArgs } from "node:util";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { decodeCapture } from "../src/bug-capture/format.ts";
import { readDrive, selectWindow, digest } from "./replay-schedule.mjs";
import { reportReplay, compareReports, summarize } from "./replay-report.mjs";
import { playInChromium } from "./replay-browser.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: "string", default: "http://127.0.0.1:5173" },
    start: { type: "string" },
    seconds: { type: "string", default: "2" },
    warmup: { type: "string", default: "0.5" },
    width: { type: "string", default: "1280" },
    height: { type: "string", default: "800" },
    ratio: { type: "string", default: "1" },
    headful: { type: "boolean", default: false },
    software: { type: "boolean", default: false },
    name: { type: "string", default: "run-" + Date.now() },
    compare: { type: "string" },
    inspect: { type: "boolean" },
    help: { type: "boolean" },
  },
});
if (values.help) {
  console.log(`Usage: npm run benchmark:replay -- FILE.c2bug [options]
  --url URL        Running production server on loopback
  --start N        Seconds after first retained frame (default last window)
  --seconds N      Measured active recording seconds, 0.25 to 180 (default 2)
  --warmup N       Preceding active seconds, 0 to 5 (default 0.5)
  --width N --height N --ratio N   CSS dimensions and DPR (1280 800 1)
  --headful        Use a separate visible Chromium window for hardware tests
  --software       Request SwiftShader for functional checks
  --inspect        Validate schedule and summarize source without a browser
  --name NAME      Create artifacts/replay/NAME.json (default timestamp)
  --compare NAME   Compare against an existing report in that directory
Runs one window. Use short serial samples. A fresh race cannot restore past
damage or AI history. Only matching replay states receive performance deltas.`);
  process.exit(0);
}

async function main() {
  const url = new URL(values.url);
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw Error("Use a local loopback server URL");
  const width = Number(values.width),
    height = Number(values.height),
    ratio = Number(values.ratio);
  if (
    !Number.isInteger(width) ||
    width < 320 ||
    width > 3840 ||
    !Number.isInteger(height) ||
    height < 200 ||
    height > 2160 ||
    !(ratio > 0 && ratio <= 3)
  )
    throw Error("Invalid viewport or device scale");
  if (positionals.length !== 1)
    throw Error("Expected one .c2bug file. See --help.");
  const file = positionals[0],
    info = await stat(file);
  if (!info.isFile() || info.size > 512 * 1024 * 1024)
    throw Error("Expected a regular capture file up to 512 MiB");
  const bytes = await readFile(file);
  const window = selectWindow(readDrive(decodeCapture(bytes)), {
    start: values.start === undefined ? undefined : Number(values.start),
    seconds: Number(values.seconds),
    warmup: Number(values.warmup),
  });
  const { track, car, samples } = window.schedule;
  console.log({
    track,
    car,
    warmup: window.skip,
    measured: samples.length - window.skip,
    steps: samples.reduce((sum, x) => sum + x.steps, 0),
    first: window.source[0].f.frameSequence,
    last: window.source.at(-1).f.frameSequence,
  });
  if (values.inspect) {
    console.log(summarize(window.source.slice(window.skip)));
    return;
  }
  const root = await realpath(fileURLToPath(new URL("../", import.meta.url)));
  let dir = root;
  for (const name of ["artifacts", "replay"]) {
    dir = join(dir, name);
    try {
      await mkdir(dir);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    if ((await realpath(dir)) !== dir)
      throw Error("Report directories cannot be symlinks");
  }
  function reportPath(name) {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(name))
      throw Error("Use a simple report name without an extension");
    return join(dir, name + ".json");
  }
  const path = reportPath(values.name);
  try {
    await stat(path);
    throw Error("Report already exists. Choose a new --name.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const base =
    values.compare === undefined
      ? undefined
      : JSON.parse(await readFile(reportPath(values.compare), "utf8"));
  const run = await playInChromium(window.schedule, {
    ...values,
    width,
    height,
    ratio,
    url: url.href,
  });
  const report = reportReplay(window, run, digest(bytes));
  await writeFile(path, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  const m = report.measured;
  const peak = report.timeline.reduce((a, b) =>
    a.frameCpuMs >= b.frameCpuMs ? a : b,
  );
  console.log({
    path,
    build: report.build,
    renderer: report.environment.renderer,
    buffer: report.environment.drawingBuffer,
    restoredRivals: report.environment.restored.length,
    unmatchedRivals: report.environment.unmatched,
    medianFps: m.medianFps,
    meanFps: m.meanFps,
    callbackMs: m.callbackMs,
    frameCpuMs: m.frameCpuMs,
    stalls100ms: m.stalls100ms,
    peak,
    originalPositionError: report.originalPositionError,
    stateHash: report.stateHash,
  });
  console.table(
    [
      "crashAttributions",
      "partsCreated",
      "explosionSprites",
      "fragmentsCreated",
      "retryRounds",
    ].map((metric) => ({
      metric,
      recording: report.original[metric],
      replay: m[metric],
    })),
  );
  if (base) {
    const comparison = compareReports(base, report);
    console.log(comparison);
    if (!comparison.matched) process.exitCode = 2;
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
