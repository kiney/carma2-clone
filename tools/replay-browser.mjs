import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { decodeCapture } from "../src/bug-capture/format.ts";
import { readDrive } from "./replay-schedule.mjs";

// Installed before the application. No network interception or mocked wall clock.
function install({ track, car, difficulty, loadSeed }) {
  localStorage.setItem("c2-selection", JSON.stringify({ track, car }));
  localStorage.setItem("c2-difficulty", String(difficulty));
  window.__c2Benchmark = (run, seed) => {
    window.driver = { run, seed };
    return loadSeed;
  };
}

async function play({
  track,
  car,
  difficulty,
  initialKeys,
  anchor,
  camera,
  seed,
  initialTime,
  samples,
}) {
  const c = window.carma,
    driver = window.driver;
  if (!driver)
    throw Error(
      "Build lacks the PERF-44 driver. Rebuild and serve production dist.",
    );
  if (
    !c.paused ||
    c.populationLoadState.opponents.state !== "ready" ||
    c.populationLoadState.pedestrians.state !== "ready" ||
    document.querySelector("#track-select").value !== track ||
    document.querySelector("#car-select").value !== car ||
    c.simulation.skill !== difficulty
  )
    throw Error("Selected race, vehicle, difficulty or population unavailable");
  const { pose, tickMs } = anchor;
  const s = c.player.state,
    sim = c.simulation;
  function restore(body, values) {
    sim.rematerializePose(
      body,
      s.position.clone().fromArray(values),
      s.orientation.clone().fromArray(values, 3),
      s.velocity.clone().fromArray(values, 7),
    );
    const state = body.state;
    state.angularVelocity.fromArray(values, 10);
    state.speed = state.velocity.dot(
      s.position.clone().set(0, 0, -1).applyQuaternion(state.orientation),
    );
  }
  restore(c.player, pose);
  const remaining = sim.cars.filter((b) => b !== c.player),
    restored = [];
  for (const other of anchor.rivals) {
    const index = remaining.findIndex((b) => b.group.name === other.name);
    if (index < 0) continue;
    restore(remaining.splice(index, 1)[0], other.pose);
    restored.push(other.name);
  }
  sim.elapsed = tickMs / 1000;
  c.stats.gameTimeMs = initialTime;
  sim.crashClock = () => c.stats.gameTimeMs;
  c.pedestrians?.resetCar(s.position);
  c.camera.position.fromArray(camera);
  c.camera.lookAt(s.position);
  const raf = () => new Promise((resolve) => requestAnimationFrame(resolve));
  // Prepare scene matrices and first-use shaders outside the capture.
  for (let i = 0; i < 3; i++)
    driver.run(await raf(), { frame: null, steps: 0 });
  const gl = c.renderer.getContext();
  gl.finish();
  driver.seed(seed);
  const key = (code, down, repeat = false) =>
    window.dispatchEvent(
      new KeyboardEvent(down ? "keydown" : "keyup", {
        code,
        repeat,
        cancelable: true,
      }),
    );
  c.paused = false;
  // Repeat avoids firing edge-triggered actions for keys held across the cut.
  for (const code of initialKeys) key(code, true, true);
  for (const sample of samples) {
    const now = await raf();
    if (
      c.paused ||
      document.hidden ||
      !c.stats.ready ||
      c.race.status !== "racing"
    )
      throw Error("Replay interrupted by pause, hidden page or terminal race");
    for (const [code, down] of sample.events) key(code, down);
    driver.run(now, sample);
  }
  c.paused = true;
  if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR)
    throw Error("WebGL error during replay");
  return {
    cars: sim.cars.map((b) => b.group.name),
    pedestrians: c.pedestrians?.count ?? 0,
    restored,
    unmatched: anchor.rivals.length - restored.length,
  };
}

export async function playInChromium(
  schedule,
  { url, width, height, ratio, headful, software },
) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
    headless: !headful,
    args: [
      "--mute-audio",
      ...(software
        ? [
            "--enable-unsafe-swiftshader",
            "--use-gl=angle",
            "--use-angle=swiftshader",
          ]
        : []),
    ],
  });
  try {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: ratio,
      acceptDownloads: true,
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("requestfailed", (req) =>
      errors.push(req.url() + " " + req.failure()?.errorText),
    );
    const { track, car, difficulty, loadSeed } = schedule;
    await page.addInitScript(install, { track, car, difficulty, loadSeed });
    await page.goto(url);
    await page.waitForFunction(
      () =>
        window.carma?.stats.ready &&
        window.carma.populationLoadState.opponents.state !== "loading" &&
        window.carma.populationLoadState.pedestrians.state !== "loading",
      null,
      { timeout: 90000 },
    );
    const roster = await page.evaluate(play, schedule);
    const downloadPromise = page.waitForEvent("download", { timeout: 30000 });
    await page.locator("#bug-capture-save").click();
    const download = await downloadPromise;
    if (errors.length) throw Error(errors.slice(0, 4).join("\n"));
    const capture = decodeCapture(await readFile(await download.path()));
    const { renderer, drawingBuffer, pixelRatio, userAgent, status } =
      capture.metadata;
    if (
      status.errors ||
      status.omittedContacts ||
      status.omittedBodies ||
      status.ring.droppedOversize ||
      status.ring.droppedInvalid
    )
      throw Error("Replay recorder lost data");
    const actual = readDrive(capture, true);
    if (actual.frames.length !== schedule.samples.length)
      throw Error("Incomplete replay capture");
    return {
      actual: actual.frames,
      build: actual.contexts.get(status.generation).build,
      environment: {
        renderer,
        drawingBuffer,
        pixelRatio,
        userAgent,
        width,
        height,
        headful,
        software,
        ...roster,
      },
    };
  } finally {
    await browser.close();
  }
}
