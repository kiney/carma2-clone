import type {
  RigidBody,
  ContactImpact,
  JointConstraintImpact,
} from "../physics/contact";
import type { CollisionHull } from "../physics/geometry";
import type { RigidJoint } from "../physics/joint";
import type {
  VehicleSimulation,
  PhysicsCaptureObserver,
} from "../physics/simulation";
import { sharedNativeRandom } from "../native-random";
import { BoundedCaptureRing, DEFAULT_CAPTURE_MAX_BYTES } from "./ring";
import { createCaptureBlob } from "./format";

type Vector = { x: number; y: number; z: number };
type Body = RigidBody & {
  group?: { name: string };
  actor?: { name: string };
  kind?: string;
  hulls?: CollisionHull[];
  joint?: RigidJoint;
  owner?: RigidBody;
  shape?: { type: string };
  attached?: boolean;
  knackered?: boolean;
  worldRecovery?: boolean;
  worldOverlapDetected?: boolean;
  overlapRecovery?: boolean;
  overlapDetected?: boolean;
  motor?: { sleeping: boolean; flags: number };
  revision?: number;
  structuralRevision?: number;
  splitRevision?: number;
  poseEpoch?: number;
  input?: {
    throttle: number;
    steer: number;
    brake: number | boolean;
    handbrake?: boolean;
  };
  damage?: {
    componentLevels: ArrayLike<number>;
    deformationRevision: number;
    repairRevision: number;
  };
};

export const BODY_COLUMNS = [
  "id",
  "kind",
  "flags",
  "px",
  "py",
  "pz",
  "qx",
  "qy",
  "qz",
  "qw",
  "vx",
  "vy",
  "vz",
  "wx",
  "wy",
  "wz",
  "candidatePx",
  "candidatePy",
  "candidatePz",
  "candidateQx",
  "candidateQy",
  "candidateQz",
  "candidateQw",
  "mass",
  "ix",
  "iy",
  "iz",
  "comX",
  "comY",
  "comZ",
  "throttle",
  "steer",
  "brake",
  "handbrake",
  "shapeRevision",
  "structuralRevision",
  "splitRevision",
  "poseEpoch",
  "deformationRevision",
  "repairRevision",
  ...Array.from({ length: 12 }, (_, i) => `damage${i}`),
] as const;
export const CONTACT_COLUMNS = [
  "a",
  "b",
  "sourceActor",
  "face",
  "normalImpulse",
  "closingSpeed",
  "solverAccepted",
  "sourceType",
  "px",
  "py",
  "pz",
  "pointBx",
  "pointBy",
  "pointBz",
  "nx",
  "ny",
  "nz",
  "aVx",
  "aVy",
  "aVz",
  "aWx",
  "aWy",
  "aWz",
  "bVx",
  "bVy",
  "bVz",
  "bWx",
  "bWy",
  "bWz",
  "faceAx",
  "faceAy",
  "faceAz",
  "faceBx",
  "faceBy",
  "faceBz",
  "faceCx",
  "faceCy",
  "faceCz",
] as const;
const STATE_HEADER = [
  "generation",
  "tick",
  "phase:0=before-containment,1=after-step,2=failed-step",
  "physicsSeconds",
  "nativeRandomState",
  "stepCpuMs",
  "bodyCount",
  "omittedBodies",
];
const CONTACT_HEADER = [
  "generation",
  "tick",
  "physicsSeconds",
  "phase:0=callback-candidate,1=after-normal-response",
  "callbackAccepted:-1=not-applicable",
  "rowCount",
  "omittedRows",
];
// One fixed-size scratch object per recorder. Keep the v1 prefix intact.
const emptyMetrics = {
  populationMs: 0,
  responseMs: 0,
  retryRounds: 0,
  guardMs: 0,
  damageMs: 0,
  smashMs: 0,
  renderMs: 0,
  deferredSteps: 0,
  crashAttributions: 0,
  partsCreated: 0,
  explosionSprites: 0,
  fragmentsCreated: 0,
  completedSteps: 0,
  gameAdvanced: 0,
};
export type FrameMetrics = typeof emptyMetrics;
const metricKeys = Object.keys(emptyMetrics) as (keyof FrameMetrics)[];
const FRAME_COLUMNS = [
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
  "frameSequence",
  "callbackIntervalMs",
  ...metricKeys,
];
const JOINT_COLUMNS = [
  "child",
  "parent",
  "normalImpulse",
  "closingSpeed",
  "sourceType",
  "rowIndex",
  "childAngularX",
  "childAngularY",
  "childAngularZ",
  "parentAngularX",
  "parentAngularY",
  "parentAngularZ",
];
const JOINT_HEADER = [
  "generation",
  "tick",
  "physicsSeconds",
  "callbackAccepted",
  "rowCount",
  "omittedRows",
];
const MAX_BODIES = 2048,
  MAX_CONTACTS = 128,
  MAX_DIRECTORY = 1024,
  MAX_KEYFRAME_REFRESH = 16;
const MiB = 1024 * 1024;

interface BodyKeyframeState {
  generation: number;
  recordSeq: number;
  timeMs: number;
  name: string;
  kind: string;
  owner: RigidBody | undefined;
  shapeType: string | undefined;
  revision: number | undefined;
  structuralRevision: number | undefined;
  splitRevision: number | undefined;
  deformationRevision: number | undefined;
  repairRevision: number | undefined;
  hullsRef: CollisionHull[] | undefined;
  hullCount: number;
  hullRefs: CollisionHull[];
  hullVertexCounts: number[];
  hullFaceCounts: number[];
  hullEdgeCounts: number[];
  hullOrderCounts: number[];
  jointRef: RigidJoint | undefined;
  jointType: string | undefined;
  jointParent: RigidBody | undefined;
  jointPlaneCount: number;
}

export interface PlaytestCaptureOptions {
  maxBytes?: number;
  maxAgeMs?: number;
  now?: () => number;
  readContext?: () => unknown;
}

/** Always-on diagnostics, not a deterministic full-game replay. No engine
 * objects are retained in the ring. IDs are weak; the bounded scalar directory
 * supplies labels even if their initial creation event has aged out. */
export class PlaytestCapture implements PhysicsCaptureObserver {
  readonly ring: BoundedCaptureRing;
  readonly memoryLimitBytes: number;
  enabled = true; // Diagnostic A/B only; no gameplay switch changes this.
  private now: () => number;
  private readContext: () => unknown;
  private ids = new WeakMap<object, number>();
  private nextId = 1;
  private directory = new Map<
    number,
    { id: number; kind: string; name: string; lastSeenMs: number }
  >();
  private generation = 0;
  private tick = 0;
  private timeMs = 0;
  private lastFrame?: number;
  private lastPlaying = false;
  private frameStart = 0;
  private frameInterval = 0;
  private frameSequence = 0;
  private lastCallback?: number;
  private callbackInterval = NaN;
  private readonly frameMetrics = { ...emptyMetrics };
  metrics?: FrameMetrics;
  private lastContext = -Infinity;
  private lastKeyframe = -Infinity;
  private stepStart = 0;
  private keyframeStates = new WeakMap<object, BodyKeyframeState>();
  private scratch = new Float64Array(4096);
  private scratchBytes = new Uint8Array(this.scratch.buffer);
  private frameScratch = new Float64Array(FRAME_COLUMNS.length);
  private frameScratchBytes = new Uint8Array(this.frameScratch.buffer);
  private textEncoder = new TextEncoder();
  private captureCpuMs = 0;
  private calls = 0;
  private errors = 0;
  private omittedBodies = 0;
  private omittedContacts = 0;
  private omittedDefinitions = 0;
  private failures: string[] = [];
  private exportCount = 0;

  constructor(options: PlaytestCaptureOptions = {}) {
    this.now = options.now ?? (() => performance.now());
    this.readContext = options.readContext ?? (() => ({}));
    this.memoryLimitBytes = options.maxBytes ?? DEFAULT_CAPTURE_MAX_BYTES;
    // Reserve half for the immutable downloadable Blob, plus bounded scratch,
    // metadata and keyframe construction. This limits recorder-owned payloads;
    // it cannot promise a ceiling for the browser's entire JavaScript heap.
    const reserve = Math.min(16 * MiB, Math.floor(this.memoryLimitBytes / 8));
    const ringBudget = Math.floor((this.memoryLimitBytes - reserve) / 2);
    this.ring = new BoundedCaptureRing({
      maxBytes: ringBudget,
      maxAgeMs: options.maxAgeMs ?? 180_000,
      maxRecords: 262_144,
      reserveBytes: Math.min(64 * 1024, Math.floor(ringBudget / 16)),
    });
  }
  private safe(work: () => void): void {
    if (!this.enabled) return;
    const start = this.now();
    try {
      work();
    } catch (error) {
      this.errors++;
      if (this.failures.length < 8)
        this.failures.push(String(error).slice(0, 512));
      // A diagnostic failure must never poison the physics tick.
      if (this.errors >= 3) this.enabled = false;
    } finally {
      this.captureCpuMs += this.now() - start;
      this.calls++;
    }
  }
  private pushJson(kind: number, value: unknown): boolean {
    const text = JSON.stringify(value);
    if (text.length > 2 * MiB) {
      this.omittedDefinitions++;
      return false;
    }
    const bytes = this.textEncoder.encode(text);
    if (bytes.length > 4 * MiB) {
      this.omittedDefinitions++;
      return false;
    }
    return this.ring.push(this.timeMs, kind, bytes);
  }
  private json(kind: number, value: unknown): boolean {
    // Bound traversal before serialization, and never invoke engine getters or
    // toJSON methods supplied through a custom diagnostic provider.
    let nodes = 0,
      chars = 0;
    const seen = new Set<object>();
    const visit = (v: unknown, depth: number): void => {
      if (++nodes > 160_000 || depth > 24)
        throw new RangeError("Diagnostic JSON exceeds traversal budget");
      if (typeof v === "string") chars += v.length;
      else if (v && typeof v === "object") {
        if (seen.has(v)) throw new TypeError("Cyclic diagnostic context");
        if (Object.getOwnPropertyDescriptor(v, "toJSON"))
          throw new TypeError("Diagnostic toJSON is unsupported");
        if (
          !Array.isArray(v) &&
          Object.getPrototypeOf(v) !== Object.prototype &&
          Object.getPrototypeOf(v) !== null
        )
          throw new TypeError("Diagnostic context must be plain JSON");
        seen.add(v);
        if (Array.isArray(v)) {
          if (v.length > 65_536)
            throw new RangeError("Diagnostic array exceeds budget");
          for (let i = 0; i < v.length; i++) {
            const d = Object.getOwnPropertyDescriptor(v, String(i));
            if (d && !("value" in d))
              throw new TypeError("Diagnostic getters are unsupported");
            if (d) visit(d.value, depth + 1);
          }
        } else {
          let keys = 0;
          for (const key in v) {
            if (!Object.hasOwn(v, key)) continue;
            if (++keys > 4096)
              throw new RangeError("Diagnostic object exceeds budget");
            chars += key.length;
            const d = Object.getOwnPropertyDescriptor(v, key)!;
            if (!("value" in d))
              throw new TypeError("Diagnostic getters are unsupported");
            visit(d.value, depth + 1);
          }
        }
        seen.delete(v);
      }
      if (chars > MiB) throw new RangeError("Diagnostic strings exceed budget");
    };
    visit(value, 0);
    return this.pushJson(kind, value);
  }
  private id(value?: object, kind = "object", label?: string): number {
    if (!value) return 0;
    let id = this.ids.get(value);
    if (!id) {
      id = this.nextId++;
      this.ids.set(value, id);
    }
    const entry = this.directory.get(id);
    if (entry) entry.lastSeenMs = this.timeMs;
    else if (this.directory.size < MAX_DIRECTORY) {
      const body = value as Body;
      this.directory.set(id, {
        id,
        kind,
        name: String(
          label ?? body.group?.name ?? body.actor?.name ?? "world-anchor",
        ).slice(0, 160),
        lastSeenMs: this.timeMs,
      });
    } else this.omittedDefinitions++;
    return id;
  }
  private numbers(count: number): Float64Array<ArrayBuffer> {
    if (this.scratch.length < count) {
      this.scratch = new Float64Array(count);
      this.scratchBytes = new Uint8Array(this.scratch.buffer);
    }
    return this.scratch;
  }
  private vector(out: Float64Array, offset: number, value?: Vector): number {
    out[offset++] = value?.x ?? NaN;
    out[offset++] = value?.y ?? NaN;
    out[offset++] = value?.z ?? NaN;
    return offset;
  }
  private bodyKind(body: Body): number {
    return body.damage
      ? 1
      : body.kind === "noncar"
        ? 2
        : body.kind === "pedestrian"
          ? 4
          : body.kind === "pedestrian-bone"
            ? 5
            : body.owner
              ? 3
              : 6;
  }
  private state(
    sim: VehicleSimulation,
    bodies: readonly RigidBody[],
    phase: number,
    cpu: number,
  ): void {
    const count = Math.min(bodies.length, MAX_BODIES);
    this.omittedBodies += bodies.length - count;
    const totalValues = STATE_HEADER.length + count * BODY_COLUMNS.length;
    const out = this.numbers(totalValues);
    out[0] = this.generation;
    out[1] = this.tick;
    out[2] = phase;
    out[3] = sim.elapsed;
    out[4] = sharedNativeRandom.state;
    out[5] = cpu;
    out[6] = count;
    out[7] = bodies.length - count;
    let p = STATE_HEADER.length;
    for (let index = 0; index < count; index++) {
      const b = bodies[index] as Body,
        s = b.state,
        prop = b.properties;
      out[p++] = this.id(
        b,
        b.damage ? "car" : (b.kind ?? (b.owner ? "part" : "body")),
      );
      out[p++] = this.bodyKind(b);
      out[p++] =
        Number(!!prop.immovable) |
        (Number(!!prop.rotationLocked) << 1) |
        (Number(!!b.attached) << 2) |
        (Number(!!b.motor?.sleeping) << 3) |
        (Number(!!b.knackered) << 4) |
        (Number(!!b.worldRecovery) << 5) |
        (Number(!!b.worldOverlapDetected) << 6) |
        (Number(!!b.overlapRecovery) << 7) |
        (Number(!!b.overlapDetected) << 8);
      p = this.vector(out, p, s.position);
      p = this.vector(out, p, s.orientation);
      out[p++] = s.orientation.w;
      p = this.vector(out, p, s.velocity);
      p = this.vector(out, p, s.angularVelocity);
      p = this.vector(out, p, s.predictedPosition);
      p = this.vector(out, p, s.predictedOrientation);
      out[p++] = s.predictedOrientation?.w ?? NaN;
      out[p++] = prop.mass;
      p = this.vector(out, p, prop.inertia);
      p = this.vector(out, p, prop.centerOfMass);
      out[p++] = b.input?.throttle ?? NaN;
      out[p++] = b.input?.steer ?? NaN;
      out[p++] = Number(b.input?.brake ?? 0);
      out[p++] = Number(!!b.input?.handbrake);
      out[p++] = b.revision ?? NaN;
      out[p++] = b.structuralRevision ?? NaN;
      out[p++] = b.splitRevision ?? NaN;
      out[p++] = b.poseEpoch ?? NaN;
      out[p++] = b.damage?.deformationRevision ?? NaN;
      out[p++] = b.damage?.repairRevision ?? NaN;
      for (let component = 0; component < 12; component++)
        out[p++] = b.damage?.componentLevels[component] ?? NaN;
    }
    this.ring.pushSlice(
      this.timeMs,
      1,
      this.scratchBytes,
      0,
      totalValues * Float64Array.BYTES_PER_ELEMENT,
    );
  }
  /** Publish pause/resume immediately: a hidden tab may not receive another
   * RAF before a long workstation lock, so a stale playing flag is unsafe. */
  setPlaying(now: number, playing: boolean): void {
    if (!playing) this.lastCallback = undefined;
    if (this.lastFrame !== undefined && this.lastPlaying)
      this.timeMs += Math.max(0, now - this.lastFrame);
    this.lastFrame = now;
    this.lastPlaying = playing;
    if (this.enabled) this.ring.advance(this.timeMs);
  }
  beginFrame(now: number, playing: boolean): void {
    const start = this.now();
    this.metrics = undefined;
    this.frameInterval =
      this.lastFrame === undefined ? 0 : Math.max(0, now - this.lastFrame);
    this.setPlaying(now, playing);
    this.frameStart = start;
    if (playing && this.enabled) {
      this.frameSequence++;
      this.callbackInterval =
        this.lastCallback === undefined ? NaN : start - this.lastCallback;
      this.lastCallback = start;
      this.metrics = Object.assign(this.frameMetrics, emptyMetrics);
    } else this.lastCallback = undefined;
  }
  endFrame(
    frame: {
      gameTimeMs: number;
      framePeriodMs: number;
      fps: number;
      drawCalls: number;
      triangles: number;
      physicsSkippedMs: number;
    },
    paused: boolean,
    camera: Vector,
  ): void {
    const metrics = this.metrics;
    this.metrics = undefined;
    if (!this.lastPlaying || !metrics) return;
    this.safe(() => {
      const out = this.frameScratch;
      out[0] = this.generation;
      out[1] = frame.gameTimeMs;
      out[2] = frame.framePeriodMs;
      out[3] = this.frameInterval;
      out[4] = this.now() - this.frameStart;
      out[5] = Number(paused);
      out[6] = frame.fps;
      out[7] = frame.drawCalls;
      out[8] = frame.triangles;
      out[9] = frame.physicsSkippedMs;
      out[10] = camera.x;
      out[11] = camera.y;
      out[12] = camera.z;
      out[13] = sharedNativeRandom.state;
      out[14] = this.frameSequence;
      out[15] = this.callbackInterval;
      for (let i = 0; i < metricKeys.length; i++)
        out[16 + i] = metrics[metricKeys[i]];
      this.ring.push(this.timeMs, 2, this.frameScratchBytes);
      if (this.timeMs - this.lastContext >= 5000) {
        for (const [id, entry] of this.directory)
          if (entry.lastSeenMs < this.timeMs - this.ring.maxAgeMs)
            this.directory.delete(id);
        this.json(4, {
          generation: this.generation,
          context: this.readContext(),
        });
        this.lastContext = this.timeMs;
      }
    });
  }
  session(): void {
    this.safe(() => {
      this.generation++;
      this.tick = 0;
      this.frameSequence = 0;
      this.lastCallback = undefined;
      this.metrics = undefined;
      this.lastKeyframe = this.lastContext = -Infinity;
      this.json(5, {
        event: "race-load",
        generation: this.generation,
        context: this.readContext(),
      });
    });
  }
  event(name: string, details: unknown): void {
    this.safe(() =>
      this.json(5, {
        event: name.slice(0, 80),
        generation: this.generation,
        details,
      }),
    );
  }
  startStep(sim: VehicleSimulation, bodies: readonly RigidBody[]): void {
    this.stepStart = this.now();
    this.safe(() => {
      this.tick++;
      this.state(sim, bodies, 0, 0);
      if (this.timeMs - this.lastKeyframe >= 5000) {
        this.keyframe(sim, bodies);
        this.lastKeyframe = this.timeMs;
      }
    });
  }
  finishStep(
    sim: VehicleSimulation,
    bodies: readonly RigidBody[],
    complete: boolean,
  ): void {
    if (complete && this.metrics) this.metrics.completedSteps++;
    this.safe(() =>
      this.state(sim, bodies, complete ? 1 : 2, this.now() - this.stepStart),
    );
  }
  contacts(
    sim: VehicleSimulation,
    impacts: readonly ContactImpact[],
    phase: 0 | 1,
    accepted?: boolean,
  ): void {
    if (!impacts.length) return;
    this.safe(() => {
      const count = Math.min(impacts.length, MAX_CONTACTS);
      this.omittedContacts += impacts.length - count;
      const totalValues =
        CONTACT_HEADER.length + count * CONTACT_COLUMNS.length;
      const out = this.numbers(totalValues);
      out[0] = this.generation;
      out[1] = this.tick;
      out[2] = sim.elapsed;
      out[3] = phase;
      out[4] = accepted === undefined ? -1 : Number(accepted);
      out[5] = count;
      out[6] = impacts.length - count;
      let p = CONTACT_HEADER.length;
      for (let index = 0; index < count; index++) {
        const r = impacts[index],
          face = r.sourceSurface;
        out[p++] = this.id(r.a, "body");
        out[p++] = this.id(r.b, "body");
        out[p++] = this.id(face?.actor, "world-actor", face?.actor?.name);
        out[p++] = face?.faceIndex ?? -1;
        out[p++] = r.normalImpulse;
        out[p++] = r.closingSpeed;
        out[p++] =
          r.solverAccepted === undefined ? -1 : Number(r.solverAccepted);
        out[p++] = r.sourceType ?? -1;
        p = this.vector(out, p, r.point);
        p = this.vector(out, p, r.pointB);
        p = this.vector(out, p, r.normal);
        p = this.vector(out, p, r.a.state.velocity);
        p = this.vector(out, p, r.a.state.angularVelocity);
        p = this.vector(out, p, r.b?.state.velocity);
        p = this.vector(out, p, r.b?.state.angularVelocity);
        p = this.vector(out, p, face?.a);
        p = this.vector(out, p, face?.b);
        p = this.vector(out, p, face?.c);
      }
      this.ring.pushSlice(
        this.timeMs,
        3,
        this.scratchBytes,
        0,
        totalValues * Float64Array.BYTES_PER_ELEMENT,
      );
    });
  }
  joints(
    sim: VehicleSimulation,
    rows: readonly JointConstraintImpact[],
    accepted: boolean,
  ): void {
    if (!rows.length) return;
    this.safe(() => {
      const count = Math.min(rows.length, 128);
      const totalValues = JOINT_HEADER.length + count * JOINT_COLUMNS.length;
      const out = this.numbers(totalValues);
      out[0] = this.generation;
      out[1] = this.tick;
      out[2] = sim.elapsed;
      out[3] = Number(accepted);
      out[4] = count;
      out[5] = rows.length - count;
      let p = JOINT_HEADER.length;
      for (let i = 0; i < count; i++) {
        const row = rows[i];
        out[p++] = this.id(row.joint.child);
        out[p++] = this.id(row.joint.parent);
        out[p++] = row.normalImpulse;
        out[p++] = row.closingSpeed;
        out[p++] = row.sourceType;
        out[p++] = row.rowIndex;
        p = this.vector(out, p, row.angularConstraintLocal);
        p = this.vector(out, p, row.parentAngularConstraintLocal);
      }
      this.ring.pushSlice(
        this.timeMs,
        7,
        this.scratchBytes,
        0,
        totalValues * Float64Array.BYTES_PER_ELEMENT,
      );
    });
  }
  private bodyKeyframeChanged(b: Body, prev: BodyKeyframeState): boolean {
    if (prev.generation !== this.generation) return true;
    if (
      prev.revision !== b.revision ||
      prev.structuralRevision !== b.structuralRevision ||
      prev.splitRevision !== b.splitRevision ||
      prev.deformationRevision !== b.damage?.deformationRevision ||
      prev.repairRevision !== b.damage?.repairRevision ||
      prev.owner !== b.owner ||
      prev.shapeType !== b.shape?.type ||
      prev.jointRef !== b.joint ||
      prev.jointType !== b.joint?.type ||
      prev.jointParent !== b.joint?.parent ||
      prev.jointPlaneCount !== (b.joint?.planeLimits.length ?? 0)
    )
      return true;
    const name = String(b.group?.name ?? b.actor?.name ?? "").slice(0, 160);
    const kind = b.kind ?? (b.owner ? "part" : "car");
    if (prev.name !== name || prev.kind !== kind) return true;
    const hulls = b.hulls;
    const hullCount = hulls?.length ?? 0;
    if (prev.hullsRef !== hulls || prev.hullCount !== hullCount) return true;
    const checked = Math.min(hullCount, 16);
    for (let i = 0; i < checked; i++) {
      const h = hulls![i];
      if (
        prev.hullRefs[i] !== h ||
        prev.hullVertexCounts[i] !== h.vertices.length ||
        prev.hullFaceCounts[i] !== h.faces.length ||
        prev.hullEdgeCounts[i] !== h.edges.length ||
        prev.hullOrderCounts[i] !== (h.vertexOrder?.length ?? -1)
      )
        return true;
    }
    return false;
  }
  private captureBodyKeyframeState(
    b: Body,
    recordSeq: number,
  ): BodyKeyframeState {
    const hulls = b.hulls;
    const hullCount = hulls?.length ?? 0;
    const checked = Math.min(hullCount, 16);
    const hullRefs = new Array<CollisionHull>(checked);
    const hullVertexCounts = new Array<number>(checked);
    const hullFaceCounts = new Array<number>(checked);
    const hullEdgeCounts = new Array<number>(checked);
    const hullOrderCounts = new Array<number>(checked);
    for (let i = 0; i < checked; i++) {
      const h = hulls![i];
      hullRefs[i] = h;
      hullVertexCounts[i] = h.vertices.length;
      hullFaceCounts[i] = h.faces.length;
      hullEdgeCounts[i] = h.edges.length;
      hullOrderCounts[i] = h.vertexOrder?.length ?? -1;
    }
    return {
      generation: this.generation,
      recordSeq,
      timeMs: this.timeMs,
      name: String(b.group?.name ?? b.actor?.name ?? "").slice(0, 160),
      kind: b.kind ?? (b.owner ? "part" : "car"),
      owner: b.owner,
      shapeType: b.shape?.type,
      revision: b.revision,
      structuralRevision: b.structuralRevision,
      splitRevision: b.splitRevision,
      deformationRevision: b.damage?.deformationRevision,
      repairRevision: b.damage?.repairRevision,
      hullsRef: hulls,
      hullCount,
      hullRefs,
      hullVertexCounts,
      hullFaceCounts,
      hullEdgeCounts,
      hullOrderCounts,
      jointRef: b.joint,
      jointType: b.joint?.type,
      jointParent: b.joint?.parent,
      jointPlaneCount: b.joint?.planeLimits.length ?? 0,
    };
  }
  private keyframe(sim: VehicleSimulation, bodies: readonly RigidBody[]): void {
    const bodyLimit = Math.min(bodies.length, 128);
    let truncated = bodies.length > 128;
    const oldestSeq = this.ring.oldestSequence;
    const refreshAgeMs = Math.max(5000, Math.floor(this.ring.maxAgeMs * 0.5));
    const dueBodies: Body[] = [];
    const refreshCandidates: { body: Body; recordSeq: number }[] = [];
    for (let i = 0; i < bodyLimit; i++) {
      const b = bodies[i] as Body;
      const prev = this.keyframeStates.get(b);
      if (
        !prev ||
        prev.recordSeq < oldestSeq ||
        this.bodyKeyframeChanged(b, prev)
      ) {
        dueBodies.push(b);
      } else if (this.timeMs - prev.timeMs >= refreshAgeMs) {
        refreshCandidates.push({ body: b, recordSeq: prev.recordSeq });
      }
    }
    if (refreshCandidates.length) {
      refreshCandidates.sort((a, b) => a.recordSeq - b.recordSeq);
      const refreshWindowSlots = Math.max(
        1,
        Math.floor((this.ring.maxAgeMs - refreshAgeMs) / 5000),
      );
      const limit = Math.min(
        refreshCandidates.length,
        Math.max(
          MAX_KEYFRAME_REFRESH,
          Math.ceil(refreshCandidates.length / refreshWindowSlots),
        ),
      );
      for (let i = 0; i < limit; i++) dueBodies.push(refreshCandidates[i].body);
    }
    if (!dueBodies.length && !truncated) return;

    let vertexBudget = 16384,
      faceBudget = 16384,
      edgeBudget = 32768,
      indexBudget = 65536,
      orderBudget = 16384;
    const entries = dueBodies.map((b) => {
      if ((b.hulls?.length ?? 0) > 16) truncated = true;
      const hulls = (b.hulls ?? []).slice(0, 16).map((h) => {
        if (h.faces.length > faceBudget) {
          truncated = true;
          return null;
        }
        let indices = 0;
        for (let f = 0; f < h.faces.length; f++)
          indices += h.faces[f].indices.length;
        if (
          h.vertices.length > vertexBudget ||
          h.faces.length > faceBudget ||
          h.edges.length > edgeBudget ||
          indices > indexBudget ||
          (h.vertexOrder?.length ?? 0) > orderBudget
        ) {
          truncated = true;
          return null;
        }
        vertexBudget -= h.vertices.length;
        faceBudget -= h.faces.length;
        edgeBudget -= h.edges.length;
        indexBudget -= indices;
        orderBudget -= h.vertexOrder?.length ?? 0;
        const vertices = new Array<[number, number, number]>(h.vertices.length);
        for (let vi = 0; vi < h.vertices.length; vi++) {
          const v = h.vertices[vi];
          vertices[vi] = [v.x, v.y, v.z];
        }
        const faces = new Array<{
          normal: [number, number, number];
          constant: number;
          indices: number[];
        }>(h.faces.length);
        for (let fi = 0; fi < h.faces.length; fi++) {
          const f = h.faces[fi];
          faces[fi] = {
            normal: [f.normal.x, f.normal.y, f.normal.z],
            constant: f.constant,
            indices: Array.from(f.indices),
          };
        }
        const edges = new Array<[number, number]>(h.edges.length);
        for (let ei = 0; ei < h.edges.length; ei++) {
          const e = h.edges[ei];
          edges[ei] = [e[0], e[1]];
        }
        return {
          nativeType: h.nativeType ?? null,
          vertices,
          faces,
          edges,
          vertexOrder: h.vertexOrder ? Array.from(h.vertexOrder) : null,
        };
      });
      const j = b.joint;
      if (
        (j?.planeLimits.length ?? 0) > 16 ||
        (b.shape && b.shape.type !== "BOX")
      )
        truncated = true;
      const vec = (v?: Vector) => (v ? [v.x, v.y, v.z] : null);
      return {
        id: this.id(b),
        name: String(b.group?.name ?? b.actor?.name ?? "").slice(0, 160),
        kind: b.kind ?? (b.owner ? "part" : "car"),
        unsupportedShape: b.shape?.type !== undefined && b.shape.type !== "BOX",
        owner: this.id(b.owner),
        hulls,
        joint: j
          ? {
              type: j.type,
              parent: this.id(j.parent),
              child: this.id(j.child),
              childAnchor: [j.childAnchor.x, j.childAnchor.y, j.childAnchor.z],
              parentAnchor: [
                j.parentAnchor.x,
                j.parentAnchor.y,
                j.parentAnchor.z,
              ],
              childAxis: vec(j.childAxis),
              parentAxis: vec(j.parentAxis),
              translationAxis: vec(j.translationAxis),
              translationTravel: j.translationTravel ?? null,
              quickHinge: j.quickHinge ?? false,
              allowNearBoundary: j.allowNearBoundary ?? false,
              hingeBasis: j.hingeBasis?.map((v) => vec(v)) ?? null,
              translationTransverse:
                j.translationTransverse?.map((v) => vec(v)) ?? null,
              planes: j.planeLimits.slice(0, 16).map((p) => ({
                child: [
                  p.childDirection.x,
                  p.childDirection.y,
                  p.childDirection.z,
                ],
                parent: [p.parentNormal.x, p.parentNormal.y, p.parentNormal.z],
              })),
            }
          : null,
      };
    });
    // Internal geometry keyframes are constructed entirely from plain arrays
    // and scalars above; serialize directly without the untrusted-provider
    // Object.getOwnPropertyDescriptor traversal.
    const pushed = this.pushJson(6, {
      generation: this.generation,
      tick: this.tick,
      physicsSeconds: sim.elapsed,
      truncated,
      collisionGeometryOnly: true,
      bodies: entries,
    });
    if (pushed) {
      const recordSeq = this.ring.nextSequence - 1;
      for (let i = 0; i < dueBodies.length; i++) {
        this.keyframeStates.set(
          dueBodies[i],
          this.captureBodyKeyframeState(dueBodies[i], recordSeq),
        );
      }
    }
  }
  get status() {
    const r = this.ring.stats;
    return {
      enabled: this.enabled,
      generation: this.generation,
      timeMs: this.timeMs,
      retainedSeconds:
        r.oldestTimeMs === null
          ? 0
          : Math.max(0, (this.timeMs - r.oldestTimeMs) / 1000),
      memoryLimitBytes: this.memoryLimitBytes,
      ring: r,
      captureCpuMs: this.captureCpuMs,
      captureCalls: this.calls,
      errors: this.errors,
      omittedBodies: this.omittedBodies,
      omittedContacts: this.omittedContacts,
      omittedDefinitions: this.omittedDefinitions,
    };
  }
  exportBlob(extra: Record<string, unknown> = {}): Blob {
    if (this.exportCount)
      throw new Error("A bug capture export is already in progress");
    this.exportCount++;
    try {
      this.safe(() =>
        this.json(4, {
          generation: this.generation,
          context: this.readContext(),
        }),
      );
      return createCaptureBlob(this.ring.exportSnapshot(), {
        type: "carma-bug-capture",
        version: 1,
        createdAt: new Date().toISOString(),
        ...extra,
        diagnosticOnly: true,
        limitations: [
          "Not a deterministic full-game replay",
          "Collision geometry keyframes are bounded; render-mesh deformation, all AI queues, async work and custom random streams are not fully serialized",
          "Candidate callbacks and accepted normal responses are distinct; friction is finalized later",
          "Retention uses active play time; pauses preserve history",
        ],
        status: this.status,
        failures: this.failures,
        directory: [...this.directory.values()],
        schemas: {
          "1": { header: STATE_HEADER, bodyColumns: BODY_COLUMNS },
          "2": { columns: FRAME_COLUMNS },
          "3": { header: CONTACT_HEADER, contactColumns: CONTACT_COLUMNS },
          "4": "UTF-8 JSON context",
          "5": "UTF-8 JSON event",
          "6": "UTF-8 JSON collision keyframe",
          "7": { header: JOINT_HEADER, jointColumns: JOINT_COLUMNS },
        },
      });
    } finally {
      this.exportCount--;
    }
  }
}
