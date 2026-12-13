import type { EdgeFeatureDiagnostics } from "./edge-feature-index";
import { Box3, Quaternion, Vector3 } from "three";
import type { CorrectionWorkingSet } from "./correction-working-set";
import type { RigidBody } from "./contact";
import {
  BodyBroadphase,
  type BodyBroadphaseDiagnostics,
} from "./body-broadphase";
import {
  isNativeSphereBody,
  nativeBodyWorldBounds,
  nativeSpherePairRows,
} from "./sphere-body";
import {
  hullBounds,
  hullPenetration,
  hullPenetrationExceeds,
  nativeHullRecoveryOverlap,
  sweepHullsFraction,
  transformHull,
  type CollisionHull,
} from "./geometry";
import {
  certifiedHullSeparation,
  translationHullFraction,
} from "./continuous-sat";
import { hasImmutableCollisionHulls } from "./immutable-hulls";
import {
  guardFirstOrderHull,
  prefixFirstOrderMotion,
  type FirstOrderMotion,
  type FirstOrderGuardCounter,
} from "./first-order-guard";

export type HullBody = RigidBody & {
  hulls: CollisionHull[];
  /** Native prior-overlap flag0x100, rebuilt from detection each tick. */
  overlapRecovery?: boolean;
};
/** Pure filter: spatial discovery omits calls for non-contacting pairs. */
export type BodyPairPredicate = (a: HullBody, b: HullBody) => boolean;
export interface GuardPose {
  position: Vector3;
  orientation: Quaternion;
}
/** Captured COM translation and global OLD-relative motion envelope.
 * angularTravel bounds excursions from OLD, NOT a Lipschitz angular rate.
 * Joint envelopes additionally enclose parent lever motion and anchor jumps. */
export interface GuardMotionEnvelope {
  delta: Vector3;
  centerOfMass: Vector3;
  angularTravel: number;
  /** COM deviation from linear translation, including an initial anchor jump. */
  centerError?: number;
}
export type PosePath = ((fraction: number) => GuardPose) & {
  /** Total travel bounds, needed when a path makes complete rotations. */
  angularTravel?: number;
  /** Native sampling-rate heuristic, including driven ancestors. Pair/world
   * resolution uses this together with observed finite turns. It is NOT the
   * conservative whole-phase momentum enclosure used to certify clearance. */
  worldAngularSampling?: number;
  /** Pure poses and immutable source geometry for this synchronous guard phase.
   * Uncertified custom paths retain private samples and conservative bounds. */
  stable?: boolean;
  /** Source-owned OLD motion envelope; unknown/custom trajectories omit it. */
  guardMotion?: GuardMotionEnvelope;
  /** Captured native free path entirely inside the fixed-axis first-order branch. */
  firstOrderMotion?: FirstOrderMotion;
  /** Captured constant pose; never infer stationarity from immovability alone. */
  constantPose?: GuardPose;
  /** Physical joints share time even when their contact masks exclude each other. */
  temporalGroup?: object;
  /** Conservative COM enclosure for parent-driven motion, including full turns. */
  centerBounds?: Box3;
};
const DEPTH_EPSILON = 1e-6;

/** Actual joint ancestry, including a flap attached to a detached roof. */
export function attachmentRoot(body: RigidBody): RigidBody {
  const visited = new Set<RigidBody>();
  while (!visited.has(body)) {
    visited.add(body);
    const joint =
      "joint" in body
        ? (body.joint as { parent: RigidBody } | undefined)
        : undefined;
    if (!joint) break;
    body = joint.parent;
  }
  return body;
}

const immutableRadii = new WeakMap<
  CollisionHull[],
  { center: Vector3; radius: number }
>();
function radius(body: HullBody) {
  if (isNativeSphereBody(body))
    return (
      Math.hypot(
        body.shape.center[0] - body.properties.centerOfMass.x,
        body.shape.center[1] - body.properties.centerOfMass.y,
        body.shape.center[2] - body.properties.centerOfMass.z,
      ) + body.shape.radius
    );
  // Mutable crash shapes have no revision certificate. Only producer-sealed
  // source geometry may survive a phase without rescanning its vertices.
  const immutable = hasImmutableCollisionHulls(body.hulls);
  const cached = immutable ? immutableRadii.get(body.hulls) : undefined;
  if (cached?.center.equals(body.properties.centerOfMass)) return cached.radius;
  let result = 0;
  for (const hull of body.hulls)
    for (const vertex of hull.vertices)
      result = Math.max(
        result,
        vertex.distanceTo(body.properties.centerOfMass),
      );
  if (immutable)
    immutableRadii.set(body.hulls, {
      center: body.properties.centerOfMass.clone(),
      radius: result,
    });
  return result;
}
function at(body: HullBody, path: PosePath, fraction: number) {
  const pose = path(fraction);
  return body.hulls.map((hull) =>
    transformHull(hull, pose.position, pose.orientation),
  );
}

export interface BodyGuardDiagnostics extends BodyBroadphaseDiagnostics {
  hullTransforms: number;
  snapshotHits: number;
  correctionEndpointHits: number;
  prefixSampleHits: number;
  pairGuardCalls: number;
  maskTests: number;
  maskRejected: number;
  attachmentPairs: number;
  dependencyMerges: number;
  revalidationCalls: number;
  conservativeFallbacks: number;
  /** Source-qualified OLD hull cells, including ordinary flagless overlap. */
  recoveryHullAdmissions: number;
  clearanceHullTests: number;
  clearanceHullCertificates: number;
  translationHullQueries: number;
  sampledIntervals: number;
  guardSatQueries: number;
  guardFeatureSweeps: number;
  firstOrderIntervals: number;
  firstOrderCertificates: number;
  firstOrderTranslationQueries: number;
  firstOrderFallbacks: number;
}
interface GeometrySnapshot {
  hulls: CollisionHull[];
  bounds: Box3[];
}
interface ImmutableSnapshot {
  source: CollisionHull[];
  pose: number[];
  geometry: GeometrySnapshot;
}
/** Only fixed producer-owned source shapes with exact constant poses survive
 * phases. Mutable crash shapes and all moving trajectories stay phase-local. */
class ImmutableGuardGeometry {
  private entries = new WeakMap<HullBody, ImmutableSnapshot>();
  get(body: HullBody, pose: GuardPose): GeometrySnapshot | undefined {
    const entry = this.entries.get(body);
    if (!entry || entry.source !== body.hulls) return;
    const p = pose.position,
      q = pose.orientation;
    return Object.is(p.x, entry.pose[0]) &&
      Object.is(p.y, entry.pose[1]) &&
      Object.is(p.z, entry.pose[2]) &&
      Object.is(q.x, entry.pose[3]) &&
      Object.is(q.y, entry.pose[4]) &&
      Object.is(q.z, entry.pose[5]) &&
      Object.is(q.w, entry.pose[6])
      ? entry.geometry
      : undefined;
  }
  set(body: HullBody, pose: GuardPose, geometry: GeometrySnapshot) {
    const p = pose.position,
      q = pose.orientation;
    this.entries.set(body, {
      source: body.hulls,
      pose: [p.x, p.y, p.z, q.x, q.y, q.z, q.w],
      geometry,
    });
  }
}
/** Moving geometry has phase lifetime. Persistent static reuse additionally
 * requires deep source immutability and an exact constant-pose certificate. */
class GuardWorkingSet {
  private radii = new Map<HullBody, number>();
  // Native fixed props have one explicit constant path for this phase. They
  // need one entry, not two nested maps and a time-sample map per prop.
  private constants = new Map<
    HullBody,
    { path: PosePath; geometry: GeometrySnapshot }
  >();
  readonly prefixes = new Map<PosePath, { source: PosePath; limit: number }>();
  private samples = new Map<
    HullBody,
    Map<PosePath, Map<number, GeometrySnapshot>>
  >();
  constructor(
    private diagnostics?: BodyGuardDiagnostics,
    private immutable?: ImmutableGuardGeometry,
    readonly edgeDiagnostics?: EdgeFeatureDiagnostics,
    private readonly correction?: Pick<CorrectionWorkingSet, "guardEndpoint">,
  ) {}
  radius(body: HullBody): number {
    let value = this.radii.get(body);
    if (value === undefined) {
      value = radius(body);
      this.radii.set(body, value);
    }
    return value;
  }
  count(
    key:
      | "clearanceHullTests"
      | "clearanceHullCertificates"
      | "translationHullQueries"
      | "sampledIntervals"
      | "guardSatQueries"
      | "guardFeatureSweeps"
      | FirstOrderGuardCounter,
  ) {
    if (this.diagnostics) this.diagnostics[key]++;
  }
  admitRecoveryHull() {
    if (this.diagnostics) this.diagnostics.recoveryHullAdmissions++;
  }
  private geometry(
    body: HullBody,
    pose: GuardPose,
    time: number,
  ): GeometrySnapshot {
    if (this.correction && (time === 0 || time === 1)) {
      const endpoint = this.correction.guardEndpoint(body, pose, time === 1);
      if (endpoint) {
        if (this.diagnostics) this.diagnostics.correctionEndpointHits++;
        return endpoint;
      }
    }
    if (this.diagnostics) this.diagnostics.hullTransforms += body.hulls.length;
    return {
      hulls: body.hulls.map((hull) =>
        transformHull(hull, pose.position, pose.orientation),
      ),
      bounds: [],
    };
  }
  sample(body: HullBody, path: PosePath, fraction: number): GeometrySnapshot {
    if (body.properties.immovable && path.constantPose) {
      const old = this.constants.get(body);
      if (old?.path === path) {
        if (this.diagnostics) this.diagnostics.snapshotHits++;
        return old.geometry;
      }
      const pose = path.constantPose;
      const retain = hasImmutableCollisionHulls(body.hulls);
      let geometry = retain ? this.immutable?.get(body, pose) : undefined;
      if (geometry) {
        if (this.diagnostics) this.diagnostics.snapshotHits++;
      } else {
        geometry = this.geometry(body, pose, 0);
        if (retain) this.immutable?.set(body, pose, geometry);
      }
      this.constants.set(body, { path, geometry });
      return geometry;
    }
    // A clipped endpoint t=1 is an interior point of the original path.
    // Use exactly the same multiplication as the prefix sampler, with no
    // rounding across native rotation steps.
    const prefix = this.prefixes.get(path);
    const source = prefix?.source ?? path;
    const time = source.constantPose
      ? 0
      : prefix
        ? fraction * prefix.limit
        : fraction;
    let paths = this.samples.get(body);
    if (!paths) this.samples.set(body, (paths = new Map()));
    let samples = paths.get(source);
    if (!samples) paths.set(source, (samples = new Map()));
    const cached = samples.get(time);
    if (cached) {
      if (this.diagnostics) {
        this.diagnostics.snapshotHits++;
        if (prefix) this.diagnostics.prefixSampleHits++;
      }
      return cached;
    }
    const value = this.geometry(
      body,
      source.constantPose ?? source(time),
      time,
    );
    samples.set(time, value);
    return value;
  }
}

/** Independent commit safety guard, NOT an alternative impulse/damage solver.
 * The original feature emitter/normal equations remain authoritative. Verify
 * the actual post-solver integration path so exhausting recollection passes
 * cannot introduce unchecked new interlocks. Native-qualified OLD overlap
 * follows recovery/solver motion for this phase, without a monotone-depth veto.
 * CCD between short angular samples also catches a crossing with clear ends. */
export function guardPairTrajectory(
  a: HullBody,
  b: HullBody,
  pathA: PosePath,
  pathB: PosePath,
  pairAllowed?: BodyPairPredicate,
  workingSet?: GuardWorkingSet,
): number {
  if (pairAllowed && !pairAllowed(a, b)) return 1;
  if (isNativeSphereBody(a) || isNativeSphereBody(b))
    return guardSpherePairTrajectory(a, b, pathA, pathB);
  interface Sample {
    hulls: CollisionHull[];
    bounds: Box3[];
    depths: number[][];
  }
  const cacheA = new Map<number, Sample>(),
    cacheB = new Map<number, Sample>();
  const sample = (
    body: HullBody,
    path: PosePath,
    cache: Map<number, Sample>,
    t: number,
  ) => {
    let value = cache.get(t);
    if (!value) {
      const geometry =
        path.stable && workingSet
          ? workingSet.sample(body, path, t)
          : { hulls: at(body, path, t), bounds: [] };
      // Penetration and escape allowances belong to this pair alone.
      value = { ...geometry, depths: [] };
      cache.set(t, value);
    }
    return value;
  };
  const getA = (t: number) => sample(a, pathA, cacheA, t),
    getB = (t: number) => sample(b, pathB, cacheB, t);
  // Hulls/bounds may be shared in this immutable phase; depths stay private to
  // this pair. Source identity alone cannot validate crush/pedestrian geometry.
  // Auxiliary results live beside pose samples rather than a persistent cache.
  const bounds = (value: Sample, i: number) =>
    (value.bounds[i] ??= hullBounds(value.hulls[i]));
  const depthAt = (sa: Sample, sb: Sample, i: number, j: number) => {
    const row = (sa.depths[i] ??= []);
    if (row[j] !== undefined) return row[j];
    if (!bounds(sa, i).intersectsBox(bounds(sb, j))) return (row[j] = 0);
    workingSet?.count("guardSatQueries");
    return (row[j] = hullPenetration(sa.hulls[i], sb.hulls[j]));
  };
  let oldSampleA = getA(0),
    oldSampleB = getB(0);
  let oldA = oldSampleA.hulls,
    oldB = oldSampleB.hulls;
  const envelopeFor = (path: PosePath): GuardMotionEnvelope | undefined => {
    if (path.constantPose)
      return {
        delta: new Vector3(),
        centerOfMass: new Vector3(),
        angularTravel: 0,
      };
    const result = path.guardMotion;
    return result &&
      Number.isFinite(result.angularTravel) &&
      result.angularTravel >= 0 &&
      Number.isFinite(result.centerError ?? 0) &&
      (result.centerError ?? 0) >= 0 &&
      result.delta.toArray().every(Number.isFinite)
      ? result
      : undefined;
  };
  const motionA = envelopeFor(pathA),
    motionB = envelopeFor(pathB);
  const allowances = (body: HullBody, envelope: GuardMotionEnvelope) => {
    const centerError = envelope.centerError ?? 0;
    const chord = 2 * Math.sin(Math.min(envelope.angularTravel, Math.PI) / 2);
    return body.hulls.map((hull) => {
      if (envelope.angularTravel === 0) return centerError;
      let radius = 0;
      const count = hull.vertexOrder?.length ?? hull.vertices.length;
      for (let i = 0; i < count; i++)
        radius = Math.max(
          radius,
          hull.vertices[hull.vertexOrder?.[i] ?? i].distanceTo(
            envelope.centerOfMass,
          ),
        );
      return centerError + radius * chord;
    });
  };
  const rotationsA = motionA && motionB ? allowances(a, motionA) : undefined,
    rotationsB = motionA && motionB ? allowances(b, motionB) : undefined;
  const relativeDelta =
    motionA && motionB ? motionB.delta.clone().sub(motionA.delta) : undefined;
  // Whole-phase separation uses a global OLD-relative angular envelope. It is
  // valid across the native integrator's quantization/branch discontinuities;
  // multiplying a presumed local angular rate by each small interval is not.
  const clear = oldA.map((hullA, i) =>
    oldB.map((hullB, j) => {
      if (!rotationsA || !rotationsB || !relativeDelta) return false;
      workingSet?.count("clearanceHullTests");
      const rotationA = rotationsA[i],
        rotationB = rotationsB[j];
      const aa = bounds(oldSampleA, i),
        bb = bounds(oldSampleB, j);
      // Shared OLD AABBs cheaply witness separation for most broadphase
      // candidates before support projections or any temporal sampling.
      const separated = (axis: "x" | "y" | "z") => {
        const d = relativeDelta[axis];
        const gap = Math.max(
          bb.min[axis] - aa.max[axis] + Math.min(0, d),
          aa.min[axis] - bb.max[axis] + Math.min(0, -d),
        );
        const scale = Math.max(
          1,
          Math.abs(aa.min[axis]),
          Math.abs(aa.max[axis]),
          Math.abs(bb.min[axis]),
          Math.abs(bb.max[axis]),
          Math.abs(d),
          rotationA + rotationB,
        );
        return gap > rotationA + rotationB + 1e-9 + 64 * Number.EPSILON * scale;
      };
      const result =
        separated("x") ||
        separated("y") ||
        separated("z") ||
        certifiedHullSeparation(
          hullA,
          hullB,
          relativeDelta,
          rotationA,
          rotationB,
        );
      if (result) workingSet?.count("clearanceHullCertificates");
      return result;
    }),
  );
  let allowed = oldA.map((_, i) =>
    oldB.map((_, j) =>
      clear[i][j] ? 0 : depthAt(oldSampleA, oldSampleB, i, j),
    ),
  );
  // Native427b37..427b50 selects recovery rows using the prior recovery flag.
  // Ordinary CCD also accepts OLD overlap without that flag (4284e4..428512
  // marks old-inside vertices for the next tick). Neither source path imposes
  // monotone SAT depth. Do not turn emitter selection into a movement veto.
  // Admission belongs to this actual OLD hull pair, not its owner/body/tree.
  // Rebuild next phase: once old geometry is clear, re-entry is checked again.
  const admitted = oldA.map((hullA, i) =>
    oldB.map((hullB, j) => {
      const result =
        !clear[i][j] &&
        allowed[i][j] > DEPTH_EPSILON &&
        nativeHullRecoveryOverlap(hullA, hullB);
      if (result) workingSet?.admitRecoveryHull();
      return result;
    }),
  );
  // Do not spend an angular sample walk proving a browser-only invariant on
  // pairs with source-qualified OLD overlap. Other hull/body/world pairs
  // retain their independent guards and ordinary source impulses/damage.
  const ignored = (i: number, j: number) => clear[i][j] || admitted[i][j];
  if (admitted.every((row, i) => row.every((_, j) => ignored(i, j)))) return 1;
  if (
    motionA?.angularTravel === 0 &&
    motionB?.angularTravel === 0 &&
    !(motionA.centerError || motionB.centerError) &&
    oldA.every((hull) => hull.faces.length > 0) &&
    oldB.every((hull) => hull.faces.length > 0)
  ) {
    let fraction = 1;
    for (let i = 0; i < oldA.length; i++)
      for (let j = 0; j < oldB.length; j++) {
        if (ignored(i, j)) continue;
        workingSet?.count("translationHullQueries");
        fraction = Math.min(
          fraction,
          translationHullFraction(
            oldA[i],
            oldB[j],
            motionA.delta,
            motionB.delta,
            allowed[i][j] + DEPTH_EPSILON,
          ),
        );
      }
    return fraction;
  }
  if (
    (pathA.constantPose || pathA.firstOrderMotion) &&
    (pathB.constantPose || pathB.firstOrderMotion) &&
    // One unresolved OLD depth forces the detailed escape walk for the
    // pair. Detect it before spending subdivision work on earlier cells.
    !allowed.some((row, i) =>
      row.some((depth, j) => depth > 0 && !ignored(i, j)),
    ) &&
    oldA.every((hull) => hull.faces.length > 0) &&
    oldB.every((hull) => hull.faces.length > 0)
  ) {
    let fraction = 1,
      complete = true;
    for (let i = 0; i < oldA.length && complete; i++)
      for (let j = 0; j < oldB.length; j++) {
        if (ignored(i, j)) continue;
        const value = guardFirstOrderHull({
          sourceA: a.hulls[i],
          sourceB: b.hulls[j],
          motionA: pathA.firstOrderMotion,
          motionB: pathB.firstOrderMotion,
          hullA: (t) => getA(t).hulls[i],
          hullB: (t) => getB(t).hulls[j],
          depthLimit: allowed[i][j] + DEPTH_EPSILON,
          count: (key) => workingSet?.count(key),
        });
        if (value === undefined) {
          complete = false;
          break;
        }
        fraction = Math.min(fraction, value);
      }
    if (complete) return fraction;
  }
  const travel = (path: PosePath) => {
    const poses = [0, 0.25, 0.5, 0.75, 1].map(path);
    return {
      poses,
      angle: Math.max(
        // The momentum/min-inertia envelope is a whole-phase clearance
        // bound, not the angular distance actually traversed. Using it as a
        // sampling rate makes thin anisotropic parts take 128 steps for an
        // ordinary ~0.2-radian turn. Captured native paths supply the same
        // rate hint used by world CCD; observed finite turns can only raise
        // this resolution. Unknown paths retain their supplied travel bound.
        Number.isFinite(path.worldAngularSampling) &&
          path.worldAngularSampling! >= 0
          ? path.worldAngularSampling!
          : (path.angularTravel ?? 0),
        poses
          .slice(1)
          .reduce(
            (sum, pose, i) =>
              sum + poses[i].orientation.angleTo(pose.orientation),
            0,
          ),
      ),
    };
  };
  const ta = travel(pathA),
    tb = travel(pathB);
  const relative = ta.poses.map((pose, i) =>
    pose.position.clone().sub(tb.poses[i].position),
  );
  const motion =
    relative
      .slice(1)
      .reduce((sum, value, i) => sum + value.distanceTo(relative[i]), 0) +
    ta.angle * (workingSet?.radius(a) ?? radius(a)) +
    tb.angle * (workingSet?.radius(b) ?? radius(b));
  if (motion < 1e-12) return 1;
  const steps = Math.min(
    128,
    Math.max(
      1,
      Math.ceil(motion / 0.01),
      Math.ceil((ta.angle + tb.angle) / 0.025),
    ),
  );
  const exceeds = (t: number, retainDepth = false) => {
    const ha = getA(t),
      hb = getB(t);
    return ha.hulls.some((_, i) =>
      hb.hulls.some((_, j) => {
        if (ignored(i, j)) return false;
        const limit = allowed[i][j] + DEPTH_EPSILON;
        const known = ha.depths[i]?.[j];
        if (known !== undefined) return known > limit;
        // Positive old overlap needs an exact endpoint depth to lower its
        // escape allowance. Otherwise only the strict SAT predicate matters.
        if (retainDepth && allowed[i][j] > 0)
          return depthAt(ha, hb, i, j) > limit;
        if (!bounds(ha, i).intersectsBox(bounds(hb, j))) return false;
        workingSet?.count("guardSatQueries");
        return hullPenetrationExceeds(ha.hulls[i], hb.hulls[j], limit);
      }),
    );
  };
  let safe = 0;
  for (let step = 1; step <= steps; step++) {
    workingSet?.count("sampledIntervals");
    const end = step / steps,
      nextSampleA = getA(end),
      nextSampleB = getB(end),
      nextA = nextSampleA.hulls,
      nextB = nextSampleB.hulls;
    let blocked = exceeds(end, true) ? end : Infinity;
    const sweptA: Box3[] = [],
      sweptB: Box3[] = [];
    for (let i = 0; i < oldA.length; i++)
      for (let j = 0; j < oldB.length; j++) {
        if (
          ignored(i, j) ||
          allowed[i][j] > DEPTH_EPSILON ||
          !oldA[i].faces.length ||
          !oldB[j].faces.length
        )
          continue;
        if (
          !(sweptA[i] ??= bounds(oldSampleA, i)
            .clone()
            .union(bounds(nextSampleA, i))
            .expandByScalar(0.001)).intersectsBox(
            (sweptB[j] ??= bounds(oldSampleB, j)
              .clone()
              .union(bounds(nextSampleB, j))
              .expandByScalar(0.001)),
          )
        )
          continue;
        workingSet?.count("guardFeatureSweeps");
        const fraction = sweepHullsFraction(
          oldA[i],
          nextA[i],
          oldB[j],
          nextB[j],
          workingSet?.edgeDiagnostics,
        );
        if (fraction === undefined || fraction < 0 || fraction > 1) continue;
        // Source emitters extend edges and accept resting/tolerance contacts.
        // Require real positive-depth evidence, never freeze a separating touch.
        for (const delta of [0.0001, 0.001, 0.01, 0.1, 0.5]) {
          const t = safe + (end - safe) * Math.min(1, fraction + delta);
          if (exceeds(t)) {
            blocked = Math.min(blocked, t);
            break;
          }
        }
      }
    if (Number.isFinite(blocked)) {
      let lo = safe,
        hi = blocked;
      for (let iteration = 0; iteration < 18; iteration++) {
        const mid = (lo + hi) / 2;
        if (exceeds(mid)) hi = mid;
        else lo = mid;
      }
      return lo;
    }
    // Non-admitted overlap retains the historical guard. Native admissions
    // last this phase, independently of within-phase SAT depth fluctuations.
    allowed = nextA.map((_, i) =>
      nextB.map((_, j) =>
        // Zero cannot decrease: a full SAT depth here would be discarded.
        ignored(i, j) || allowed[i][j] === 0
          ? allowed[i][j]
          : Math.min(allowed[i][j], depthAt(nextSampleA, nextSampleB, i, j)),
      ),
    );
    oldA = nextA;
    oldB = nextB;
    oldSampleA = nextSampleA;
    oldSampleB = nextSampleB;
    safe = end;
  }
  return 1;
}

/** Independent post-solver safety uses the same analytic sphere features.
 * There is no tessellated fallback or collider expansion. Source old-overlap
 * rejection intentionally allows an already embedded shape to escape. */
function guardSpherePairTrajectory(
  a: HullBody,
  b: HullBody,
  pathA: PosePath,
  pathB: PosePath,
): number {
  const angle = (path: PosePath) =>
    Math.max(
      path.angularTravel ?? 0,
      [0, 0.25, 0.5, 0.75].reduce(
        (n, t) => n + path(t).orientation.angleTo(path(t + 0.25).orientation),
        0,
      ),
    );
  const samples = Math.min(
    128,
    Math.max(1, Math.ceil(Math.max(angle(pathA), angle(pathB)) / 0.05)),
  );
  const probe = (
    body: HullBody,
    old: GuardPose,
    next: GuardPose,
  ): HullBody => ({
    ...body,
    state: {
      ...body.state,
      position: old.position,
      orientation: old.orientation,
      predictedPosition: next.position,
      predictedOrientation: next.orientation,
    },
  });
  let oldA = pathA(0),
    oldB = pathB(0);
  for (let i = 1; i <= samples; i++) {
    const nextA = pathA(i / samples),
      nextB = pathB(i / samples),
      aa = probe(a, oldA, nextA),
      bb = probe(b, oldB, nextB);
    const boundsA = nativeBodyWorldBounds(a, oldA.position, oldA.orientation)
        .union(nativeBodyWorldBounds(a, nextA.position, nextA.orientation))
        .expandByScalar(0.005),
      boundsB = nativeBodyWorldBounds(b, oldB.position, oldB.orientation)
        .union(nativeBodyWorldBounds(b, nextB.position, nextB.orientation))
        .expandByScalar(0.005);
    if (boundsA.intersectsBox(boundsB)) {
      const rows = nativeSpherePairRows(aa, bb);
      if (rows.length) {
        // Preserve the clear portion of a fast straight sweep. Returning the
        // previous angular sample alone could freeze a whole 40ms tick even
        // when the original feature is reached near its end.
        let safe = (i - 1) / samples,
          blocked = i / samples;
        for (let iteration = 0; iteration < 8; iteration++) {
          const mid = (safe + blocked) / 2;
          if (
            nativeSpherePairRows(
              probe(a, oldA, pathA(mid)),
              probe(b, oldB, pathB(mid)),
            ).length
          )
            blocked = mid;
          else safe = mid;
        }
        return safe;
      }
    }
    oldA = nextA;
    oldB = nextB;
  }
  return 1;
}

/** Couple attachment and actual conflicting trajectories, not broadphase
 * proximity. Revalidate unequal prefixes: slowing one body can create a new
 * crossing. Full-path bounds enclose every tested prefix and rotation arc.
 * Only certified immutable constant geometry and broadphase indexes survive
 * phases; damage, motion, masks, coupling and fractions are recomputed. */
export class BodyTrajectoryGuard {
  private broadphase = new BodyBroadphase();
  private immutable = new ImmutableGuardGeometry();
  clear() {
    this.broadphase = new BodyBroadphase();
    this.immutable = new ImmutableGuardGeometry();
  }
  run(
    bodies: readonly HullBody[],
    paths: Map<HullBody, PosePath>,
    pairAllowed?: BodyPairPredicate,
    diagnostics?: BodyGuardDiagnostics,
    edgeDiagnostics?: EdgeFeatureDiagnostics,
    correction?: Pick<CorrectionWorkingSet, "guardEndpoint">,
  ): Map<HullBody, number> {
    if (diagnostics) {
      diagnostics.hullTransforms =
        diagnostics.correctionEndpointHits =
        diagnostics.prefixSampleHits =
        diagnostics.snapshotHits =
        diagnostics.pairGuardCalls =
        diagnostics.maskRejected =
        diagnostics.maskTests =
        diagnostics.attachmentPairs =
        diagnostics.dependencyMerges =
        diagnostics.revalidationCalls =
        diagnostics.conservativeFallbacks =
        diagnostics.recoveryHullAdmissions =
        diagnostics.clearanceHullTests =
        diagnostics.clearanceHullCertificates =
        diagnostics.translationHullQueries =
        diagnostics.sampledIntervals =
        diagnostics.guardSatQueries =
        diagnostics.guardFeatureSweeps =
        diagnostics.firstOrderIntervals =
        diagnostics.firstOrderCertificates =
        diagnostics.firstOrderTranslationQueries =
        diagnostics.firstOrderFallbacks =
          0;
    }
    const workingSet = new GuardWorkingSet(
      diagnostics,
      this.immutable,
      edgeDiagnostics,
      correction,
    );
    const parents = bodies.map((_, i) => i);
    const roots = bodies.map(attachmentRoot);
    const find = (i: number): number =>
      parents[i] === i ? i : (parents[i] = find(parents[i]));
    const union = (i: number, j: number) => {
      parents[find(j)] = find(i);
    };
    const temporalGroups = new Map<object, number>();
    bodies.forEach((body, i) => {
      const group = paths.get(body)!.temporalGroup;
      if (!group) return;
      const previous = temporalGroups.get(group);
      if (previous === undefined) temporalGroups.set(group, i);
      else union(previous, i);
    });
    const bounds = bodies.map((body) => {
      const path = paths.get(body)!;
      if (
        !isNativeSphereBody(body) &&
        body.properties.immovable &&
        path.stable &&
        path.constantPose
      ) {
        const sample = workingSet.sample(body, path, 0);
        const box = new Box3();
        for (let i = 0; i < sample.hulls.length; i++)
          box.union((sample.bounds[i] ??= hullBounds(sample.hulls[i])));
        return box.expandByScalar(DEPTH_EPSILON);
      }
      const center = (pose: GuardPose) =>
        body.properties.centerOfMass
          .clone()
          .applyQuaternion(pose.orientation)
          .add(pose.position);
      return (
        path.centerBounds?.clone() ??
        new Box3().setFromPoints(
          [0, 0.25, 0.5, 0.75, 1].map((t) => center(path(t))),
        )
      ).expandByScalar(
        workingSet.radius(body) +
          2 * body.properties.centerOfMass.length() +
          DEPTH_EPSILON +
          // Sphere-pair probes expand BOTH participant AABBs by .005. Put
          // that combined clearance on the sphere so unrelated static hulls
          // retain their tight bounds, including when a limb is registered.
          (isNativeSphereBody(body) ? 0.01 : 0),
      );
    });
    const candidates = this.broadphase.pairs(bodies, bounds, diagnostics);
    // Mask-sensitive attachment unions apply even for nonoverlapping/static
    // siblings. Enumerate only each ancestry group, then restore source i,j order.
    const groups = new Map<RigidBody, number[]>();
    roots.forEach((root, i) => {
      const indices = groups.get(root);
      if (indices) indices.push(i);
      else groups.set(root, [i]);
    });
    for (const indices of groups.values())
      for (let a = 0; a < indices.length; a++)
        for (let b = a + 1; b < indices.length; b++) {
          candidates.push([indices[a], indices[b]]);
          if (diagnostics) diagnostics.attachmentPairs++;
        }
    candidates.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const pairs: [number, number][] = [];
    let previousI = -1,
      previousJ = -1;
    for (const [i, j] of candidates) {
      if (i === previousI && j === previousJ) continue;
      previousI = i;
      previousJ = j;
      if (diagnostics) diagnostics.maskTests++;
      if (pairAllowed && !pairAllowed(bodies[i], bodies[j])) {
        if (diagnostics) diagnostics.maskRejected++;
        continue;
      }
      if (roots[i] === roots[j]) {
        union(i, j);
        continue;
      }
      pairs.push([i, j]);
    }
    // A full-path pair result certifies every common prefix up to its limit.
    // Record all certificates before assigning different component prefixes.
    const certificates = pairs.map(([i, j]) => {
      if (diagnostics) diagnostics.pairGuardCalls++;
      const fraction = guardPairTrajectory(
        bodies[i],
        bodies[j],
        paths.get(bodies[i])!,
        paths.get(bodies[j])!,
        pairAllowed,
        workingSet,
      );
      if (
        fraction < 1 &&
        !bodies[i].properties.immovable &&
        !bodies[j].properties.immovable
      )
        union(i, j);
      return fraction;
    });
    const caps = new Map<number, number>();
    const assignCaps = () => {
      caps.clear();
      for (let k = 0; k < pairs.length; k++)
        for (const index of pairs[k])
          if (!bodies[index].properties.immovable) {
            const root = find(index);
            caps.set(root, Math.min(caps.get(root) ?? 1, certificates[k]));
          }
    };
    assignCaps();
    const limit = (i: number) =>
      bodies[i].properties.immovable ? 1 : (caps.get(find(i)) ?? 1);
    const fallback = (seed?: number) => {
      // An independent clamp can introduce contacts across candidate edges.
      // Fall back over the complete allowed broadphase component, never just
      // the currently known interaction group. Original certificates suffice.
      let affected: Set<number> | undefined;
      if (seed !== undefined) {
        const broadParents = bodies.map((_, i) => find(i));
        const broadFind = (i: number): number =>
          broadParents[i] === i
            ? i
            : (broadParents[i] = broadFind(broadParents[i]));
        for (const [i, j] of pairs)
          if (
            !bodies[i].properties.immovable &&
            !bodies[j].properties.immovable
          )
            broadParents[broadFind(j)] = broadFind(i);
        const root = broadFind(seed);
        affected = new Set(
          bodies.map((_, i) => i).filter((i) => broadFind(i) === root),
        );
      }
      for (const [i, j] of pairs)
        if (
          (!affected || affected.has(i)) &&
          !bodies[i].properties.immovable &&
          !bodies[j].properties.immovable
        )
          union(i, j);
      assignCaps();
      if (diagnostics) diagnostics.conservativeFallbacks++;
    };
    if (
      bodies.some(
        (body) => body.properties.immovable && !paths.get(body)!.constantPose,
      )
    ) {
      // Arbitrary moving immovable providers have no common-prefix proof;
      // retain their previous conservative behavior. Runtime static paths
      // explicitly supply constantPose, including post-projection guards.
      fallback();
    } else {
      const wrappers = new Map<HullBody, { limit: number; path: PosePath }>();
      const prefix = (i: number, value: number): PosePath => {
        const body = bodies[i],
          source = paths.get(body)!;
        if (value === 1 || source.constantPose) return source;
        const old = wrappers.get(body);
        if (old?.limit === value) return old.path;
        const path: PosePath = (t) => source(t * value);
        path.stable = source.stable;
        // Total angular travel is a bound, not a promise of uniform rate.
        path.angularTravel = source.angularTravel;
        if (source.worldAngularSampling !== undefined)
          path.worldAngularSampling = source.worldAngularSampling * value;
        if (source.firstOrderMotion)
          path.firstOrderMotion = prefixFirstOrderMotion(
            source.firstOrderMotion,
            value,
          );
        if (source.guardMotion)
          path.guardMotion = {
            delta: source.guardMotion.delta.clone().multiplyScalar(value),
            centerOfMass: source.guardMotion.centerOfMass,
            // Keep the full OLD envelope: quantized joint rotations can have
            // a fixed angular error which must not shrink with the prefix.
            angularTravel: source.guardMotion.angularTravel,
            centerError: source.guardMotion.centerError,
          };
        workingSet.prefixes.set(path, { source, limit: value });
        wrappers.set(body, { limit: value, path });
        return path;
      };
      const checked = pairs.map(() => [-1, -1]);
      let checks = 0,
        changed = true;
      const budget = Math.max(64, pairs.length * 4);
      while (changed) {
        changed = false;
        for (let k = 0; k < pairs.length; k++) {
          const [i, j] = pairs[k],
            a = limit(i),
            b = limit(j);
          // All same-component paths have the same prefix. Static paths are
          // constant, so their movable partner also retains its certificate.
          if (
            a === b ||
            bodies[i].properties.immovable ||
            bodies[j].properties.immovable
          )
            continue;
          if (checked[k][0] === a && checked[k][1] === b) continue;
          if (++checks > budget) {
            fallback(i);
            // This component is now certified; retain the exhausted global
            // budget and seal other unresolved components without more sweeps.
            changed = true;
            continue;
          }
          checked[k] = [a, b];
          if (diagnostics) {
            diagnostics.pairGuardCalls++;
            diagnostics.revalidationCalls++;
          }
          const fraction = guardPairTrajectory(
            bodies[i],
            bodies[j],
            prefix(i, a),
            prefix(j, b),
            pairAllowed,
            workingSet,
          );
          if (fraction >= 1) continue;
          const first = find(i),
            second = find(j);
          const common = Math.min(caps.get(first) ?? 1, caps.get(second) ?? 1);
          union(first, second);
          caps.delete(first);
          caps.delete(second);
          caps.set(find(i), common);
          // Their original trajectories were certified at a common prefix;
          // applying fraction again would clip the wrong relative-time paths.
          changed = true;
          if (diagnostics) diagnostics.dependencyMerges++;
        }
      }
    }
    return new Map(bodies.map((body, i) => [body, caps.get(find(i)) ?? 1]));
  }
}

/** pairAllowed is a pure predicate; omitted far/static pairs cannot contact. */
export function guardBodyTrajectories(
  bodies: readonly HullBody[],
  paths: Map<HullBody, PosePath>,
  pairAllowed?: BodyPairPredicate,
): Map<HullBody, number> {
  return new BodyTrajectoryGuard().run(bodies, paths, pairAllowed);
}
