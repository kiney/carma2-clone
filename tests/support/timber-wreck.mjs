/** Local numerical reconstruction only; captured/original geometry stays ignored. */
import { readFile, open } from "node:fs/promises";
import {
  CAPTURE_MAGIC,
  CAPTURE_FORMAT_VERSION,
  CAPTURE_FILE_HEADER_BYTES,
  CAPTURE_RECORD_HEADER_BYTES,
  DEFAULT_CAPTURE_MAX_METADATA_BYTES,
} from "../../src/bug-capture/format.ts";
import {
  DEFAULT_CAPTURE_MAX_RECORDS,
  DEFAULT_CAPTURE_MAX_BYTES,
} from "../../src/bug-capture/ring.ts";
import { Group, Vector3 } from "three";
import { createAssetStore } from "../../server/assets.mjs";
import { Assets } from "../../src/content.ts";
import { parseTrackSmashables } from "../../src/world-smash.ts";
import { parsePedSpawnSpecs } from "../../src/pedestrians.ts";
import { markNativePedSpawnMaterials } from "../../src/ped-spawn-materials.ts";
import { DamageSystem } from "../../src/damage.ts";
import {
  createSimulatedCar,
  VehicleSimulation,
} from "../../src/physics/simulation.ts";
import { WorldCollision } from "../../src/world.ts";
import { captureWorldSource } from "../../src/world-source.ts";
import { prepareNativeWorldScene } from "../../src/native-world-scene.ts";
import { captureNativeTrackSceneLayout } from "../../src/native-track-scene-layout.ts";
import { prepareNativeTrackSceneEdges } from "../../src/track-edge-preparation.ts";
import { parseSurfaceModifiers } from "../../src/physics/surfaces.ts";
import { hydrateCapturedBodies } from "./captured-bodies.mjs";

const ROOT = new URL("../../artifacts/bug-captures/", import.meta.url);
const tuple = (v) => (Array.isArray(v) ? v : [v.x, v.y, v.z]);

// Read one numeric packet directly. Decoding the complete 250 MiB capture would
// needlessly retain thousands of unrelated pedestrian/contact records.
async function readTimberWreckState(tick) {
  const file = await open(new URL("2026-12-12-0059-slideshow.c2bug", ROOT));
  try {
    const header = Buffer.alloc(CAPTURE_FILE_HEADER_BYTES);
    await file.read(header, 0, header.length, 0);
    if (
      header.toString("ascii", 0, 8) !== CAPTURE_MAGIC ||
      header.readUInt32LE(8) !== CAPTURE_FORMAT_VERSION
    )
      throw Error("Unsupported local TIMBER capture");
    const metadataLength = header.readUInt32LE(12);
    if (metadataLength > DEFAULT_CAPTURE_MAX_METADATA_BYTES)
      throw Error("Capture metadata exceeds limit");
    const metadataBytes = Buffer.alloc(metadataLength);
    await file.read(metadataBytes, 0, metadataLength, header.length);
    const metadata = JSON.parse(metadataBytes.toString("utf8"));
    const schema = metadata.schemas["1"];
    const stride = schema.bodyColumns.length;
    if (
      !Array.isArray(schema.bodyColumns) ||
      !stride ||
      stride > 256 ||
      schema.header.length !== 8
    )
      throw Error("Unexpected TIMBER state schema");
    const record = Buffer.alloc(CAPTURE_RECORD_HEADER_BYTES);
    let offset = header.length + metadataLength;
    const fileSize = (await file.stat()).size;
    if (
      header.readUInt32LE(16) > DEFAULT_CAPTURE_MAX_RECORDS ||
      fileSize > DEFAULT_CAPTURE_MAX_BYTES
    )
      throw Error("Capture exceeds recorder limits");
    for (let i = 0; i < header.readUInt32LE(16); i++) {
      if (offset + record.length > fileSize)
        throw Error("Truncated capture record");
      await file.read(record, 0, record.length, offset);
      const kind = record.readUInt32LE(8),
        length = record.readUInt32LE(12);
      offset += record.length;
      if (offset + length > fileSize) throw Error("Truncated capture payload");
      if (kind === 1) {
        const prefix = Buffer.alloc(schema.header.length * 8);
        const rowsSize = length - prefix.length;
        if (
          rowsSize < 0 ||
          rowsSize % (stride * 8) ||
          rowsSize > 2048 * stride * 8
        )
          throw Error("Invalid TIMBER state size");
        await file.read(prefix, 0, prefix.length, offset);
        if (prefix.readDoubleLE(8) === tick && prefix.readDoubleLE(16) === 0) {
          const bytes = Buffer.alloc(length);
          await file.read(bytes, 0, length, offset);
          const rows = new Map();
          for (let j = schema.header.length; j < length / 8; j += stride) {
            const row = Object.fromEntries(
              schema.bodyColumns.map((key, k) => [
                key,
                bytes.readDoubleLE((j + k) * 8),
              ]),
            );
            if ([4, 612, 613].includes(row.id)) rows.set(row.id, row);
          }
          if (rows.size !== 3)
            throw Error("TIMBER wreck bodies absent from selected tick");
          return { rows, physicsSeconds: prefix.readDoubleLE(24) };
        }
      }
      offset += length;
    }
    throw Error(`TIMBER capture tick ${tick} absent`);
  } finally {
    await file.close();
  }
}

export async function timberWreckFixture() {
  const detail = JSON.parse(
    await readFile(new URL("timber-0059/detail.json", ROOT), "utf8"),
  );
  const before = await readTimberWreckState(15200);
  const ids = [4, 612, 613];
  const snapshot = {
    bodies: detail.bodies.map((row, i) => {
      const state = before.rows.get(ids[i]);
      return {
        id: ids[i],
        name: row.name,
        type: i ? "part" : "car",
        ...(i ? { owner: 4 } : {}),
        flags: {
          worldRecovery: !!(state.flags & 32),
          worldOverlapDetected: !!(state.flags & 64),
          overlapRecovery: !!(state.flags & 128),
          overlapDetected: !!(state.flags & 256),
        },
        state: {
          position: [state.px, state.py, state.pz],
          orientation: [state.qx, state.qy, state.qz, state.qw],
          velocity: [state.vx, state.vy, state.vz],
          angularVelocity: [state.wx, state.wy, state.wz],
        },
        properties: {
          ...row.properties,
          inertia: tuple(row.properties.inertia),
          centerOfMass: tuple(row.properties.centerOfMass),
          immovable: false,
        },
        hulls: row.hulls.map((h) => ({
          ...h,
          vertices: h.vertices.map(tuple),
          faces: h.faces.map((f) => ({ ...f, normal: tuple(f.normal) })),
        })),
        ...(row.joint
          ? {
              joint: {
                ...row.joint,
                parent: 4,
                planeLimits: row.joint.planeLimits.map((l) => ({
                  childDirection: tuple(l.childDirection),
                  parentNormal: tuple(l.parentNormal),
                })),
                hingeBasis: row.joint.hingeBasis?.map(tuple),
              },
            }
          : {}),
      };
    }),
  };
  const hydrated = hydrateCapturedBodies(snapshot);
  const store = await createAssetStore(
    process.env.CARMA2_ROOT || "carma2_orig",
  );
  const assets = new Assets();
  assets.manifest = store.manifest;
  assets.lookup = new Map(
    store.manifest.map((e) => [e.path.toLowerCase(), e.path]),
  );
  assets.bytes = async (path) => {
    const bytes = await store.read(path);
    if (!bytes) throw Error(`Original resource absent: ${path}`);
    return bytes;
  };
  await assets.common(() => {});
  const generated = assets.generatedTrackMaterials();
  const track = await assets.scene("data/RACES/timber2", "timber2", {
    shading: 1,
    storage: "track",
    defaultMaterial: generated.defaultTrackMaterial,
  });
  prepareNativeTrackSceneEdges(track);
  const initialLayout = captureNativeTrackSceneLayout(track);
  if (!initialLayout.resolved) throw Error(initialLayout.requiredProvider);
  const trackText = await assets.text("data/RACES/timber2/timber2.txt");
  const specs = parseTrackSmashables(
    trackText,
    "data/RACES/timber2/timber2.txt",
  );
  const smashMaterials = specs.map((spec) =>
    spec.trigger.kind === "material"
      ? (track.findSourceMaterial(spec.trigger.name) ?? null)
      : null,
  );
  markNativePedSpawnMaterials(
    parsePedSpawnSpecs(trackText).map(
      (spec) => track.findSourceMaterial(spec.material) ?? null,
    ),
  );
  const nativeWorld = prepareNativeWorldScene(track, {
    initialLayout,
    ...generated,
    smashSpecs: specs.map((spec, i) => ({
      material: smashMaterials[i],
      triggerType: ["material", "model", "number"].indexOf(spec.trigger.kind),
      mode: [
        "nochange",
        "decal",
        "texturechange",
        "remove",
        "replacemodel",
        "crush",
      ].indexOf(spec.mode),
      levelCount: spec.levels.length,
    })),
    actorSpecs: specs.map((spec) => ({
      model:
        spec.trigger.kind === "model"
          ? (track.findSourceModel(spec.trigger.name) ?? null)
          : null,
      triggerType:
        spec.trigger.kind === "material"
          ? 0
          : spec.trigger.kind === "model"
            ? 1
            : 2,
      targetCode: (spec.connotations?.variableChanges[0]?.[0] ?? 0) & 0xffff,
    })),
    race: null,
    pixelBits: 16,
    spawnPedsOnFace() {},
  });
  const world = new WorldCollision(
    track.group,
    parseSurfaceModifiers(trackText),
    captureWorldSource(track.group, {
      modelPreparation: "track",
      initialNativeLayout: initialLayout,
    }),
    nativeWorld,
  );
  const scene = new Group();
  scene.add(track.group);
  const original = await assets.scene("data/CARS/coupe", "coupe");
  const text = await assets.text("data/CARS/coupe/coupe.txt");
  const damage = new DamageSystem(assets, original.group, text);
  await damage.init();
  damage.damageContext.random = () => 0.5;
  const car = createSimulatedCar(
    original.group,
    text,
    damage,
    new Vector3(),
    0,
    false,
  );
  Object.assign(car, {
    state: { ...car.state, ...hydrated.bodies[0].state },
    hulls: hydrated.bodies[0].hulls,
    properties: hydrated.bodies[0].properties,
  });
  car.shapeVertices = car.hulls.map((h) => h.vertices.map((v) => v.clone()));
  car.knackered = true;
  const simulation = new VehicleSimulation(world, scene);
  simulation.elapsed = before.physicsSeconds;
  simulation.add(car);
  scene.add(car.group);
  const bodies = [car];
  for (const captured of hydrated.bodies.slice(1)) {
    const part = damage.runtimeParts.findIndex(
      (p) => p.actor.name.toLowerCase() === captured.capturedName.toLowerCase(),
    );
    if (part < 0)
      throw Error(`Original coupe part ${captured.capturedName} absent`);
    damage.runtimeParts[part].state.phase = 1;
    const actor = damage.runtimeParts[part].actor;
    actor.removeFromParent();
    scene.add(actor);
    const body = { ...captured, owner: car, part, actor };
    body.joint.child = body;
    body.joint.parent = car;
    simulation.debris.push(body);
    if (simulation.phil.addActiveImmediate(body) !== 0)
      throw Error("Fixture part PHIL admission failed");
    bodies.push(body);
  }
  Object.assign(car, snapshot.bodies[0].flags);
  const recorded = before.rows.get(4);
  damage.componentLevels.set(
    Array.from({ length: 12 }, (_, i) => recorded[`damage${i}`]),
  );
  damage.lastComponentLevels.set(damage.componentLevels);
  return {
    simulation,
    car,
    bodies,
    dispose() {
      simulation.dispose();
      track.dispose();
      original.dispose();
    },
  };
}
