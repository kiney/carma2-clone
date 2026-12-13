import { Box3, Quaternion, Vector3 } from "three";
import type {
  Contact,
  RigidBody,
  RigidProperties,
  RigidState,
} from "./contact";
import {
  hullBounds,
  collectHullRecoveryGeometry,
  collectPairOldGeometry,
  type CollisionHull,
  type HullRecoveryGeometry,
  type PairOldGeometry,
} from "./geometry";
import type { GuardPose, HullBody } from "./pair-guard";
import type { RigidJoint } from "./joint";
import { hasImmutableCollisionHulls } from "./immutable-hulls";
import type { Surface } from "../world";
import {
  NativeWorldContactCache,
  type NativeWorldContactDiagnostics,
  type NativeWorldContactResult,
} from "./native-world-contact-cache";
import {
  RetainedPairDiscovery,
  type PairDiscoveryDiagnostics,
} from "./pair-discovery";
import type {
  BodyBroadphase,
  BroadphaseBody,
  BodyBroadphaseDiagnostics,
} from "./body-broadphase";

/** Contact/world maps last one tick. Exact source/pose certificates and weakly
 * owned geometry may persist; each new tick explicitly admits its snapshots. */
export type CorrectionToken = object;
export interface CorrectionGeometrySnapshot {
  readonly body: HullBody;
  readonly shapeToken: CorrectionToken;
  readonly oldPoseToken: CorrectionToken;
  readonly nextPoseToken: CorrectionToken;
  readonly cacheable: boolean;
}
export interface CorrectionBodySnapshot extends CorrectionGeometrySnapshot {
  readonly token: CorrectionToken;
}
export interface CorrectionDiagnostics extends NativeWorldContactDiagnostics {
  validityChecks?: number;
  geometryValidityChecks?: number;
  validityChanges?: number;
  geometryTransforms?: number;
  geometryHits?: number;
  boundsBuilds?: number;
  boundsHits?: number;
  boundsVertexTransforms?: number;
  pairTests?: number;
  pairHits?: number;
  pairFeatureTests?: number;
  pairFeatureHits?: number;
  pairGeometryInvalidations?: number;
  pairRecoveryInvalidations?: number;
  pairRowsExcluded?: number;
  pairRecoveryGeometryTests?: number;
  pairRecoveryGeometryHits?: number;
  pairOldGeometryTests?: number;
  pairOldGeometryHits?: number;
  worldTests?: number;
  worldHits?: number;
}
export interface CorrectionGeometry {
  old: CollisionHull[];
  next: CollisionHull[];
  oldHullBounds: Box3[];
  nextHullBounds: Box3[];
  oldBounds: Box3;
  nextBounds: Box3;
  bounds: Box3;
}
export interface CorrectionPairResult {
  /** Raw emitter rows, never solved ContactImpact records. Preserve order. */
  contacts: Contact[];
  /** Replay on both bodies even when contacts is empty. */
  overlap: boolean;
}
export interface CorrectionWorldResult<T> {
  value: T;
  /** Restore these candidate values on a hit before continuing collection. */
  position: Vector3;
  orientation: Quaternion;
}
export type CorrectionBoundsProvider = (
  body: HullBody,
  position: Vector3,
  orientation: Quaternion,
  hulls: CollisionHull[],
) => Box3;

type Visit = (value: unknown) => void;
type Walk = (visit: Visit) => void;
/** Compare the previous scalar/identity stream without allocating deep arrays.
 * A changed stream is captured once. Object.is retains signed zero and NaN. */
class ExactValues {
  private readonly values: unknown[] = [];
  token: CorrectionToken = {};
  update(walk: Walk, force = false): boolean {
    const values = this.values,
      length = values.length;
    let index = 0,
      changed = force;
    walk((value) => {
      if (!changed && (index >= length || !Object.is(value, values[index])))
        changed = true;
      if (changed) values[index] = value;
      index++;
    });
    if (!changed && index === length) return false;
    values.length = index;
    this.token = {};
    return true;
  }
}
function vector(value: Vector3 | Quaternion | undefined, visit: Visit) {
  visit(value);
  if (!value) return;
  visit(value.x);
  visit(value.y);
  visit(value.z);
  if ("w" in value) visit(value.w);
}
/** Pose slots may be recreated with identical values after a diagnostic reset.
 * Transforms consume their numbers, while state identity remains certified. */
function poseNumbers(value: Vector3 | Quaternion | undefined, visit: Visit) {
  visit(value !== undefined);
  if (!value) return;
  visit(value.x);
  visit(value.y);
  visit(value.z);
  if ("w" in value) visit(value.w);
}
function numbers(value: readonly number[] | undefined, visit: Visit) {
  visit(value);
  if (!value) return;
  visit(value.length);
  for (const number of value) visit(number);
}
function hull(value: CollisionHull, visit: Visit) {
  visit(value);
  visit(value.nativeType);
  visit(value.vertices);
  visit(value.vertices.length);
  for (const vertex of value.vertices) vector(vertex, visit);
  numbers(value.vertexOrder, visit);
  visit(value.faces);
  visit(value.faces.length);
  for (const face of value.faces) {
    visit(face);
    vector(face.normal, visit);
    visit(face.constant);
    numbers(face.indices, visit);
  }
  visit(value.edges);
  visit(value.edges.length);
  for (const edge of value.edges) numbers(edge, visit);
}
interface OptionalShape {
  type?: string;
  tag?: number;
  bounds?: { min: readonly number[]; max: readonly number[] };
  center?: readonly number[];
  radius?: number;
  radiusSquared?: number;
  hull?: CollisionHull;
  endpoints?: readonly (readonly number[])[];
  edge?: readonly number[];
}
interface ScalarVector {
  source: Vector3;
  x: number;
  y: number;
  z: number;
}
interface SealedResponseInput {
  state: RigidState;
  properties: RigidProperties;
  hulls: CollisionHull[];
  px: number;
  py: number;
  pz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  velocity: ScalarVector;
  omega: ScalarVector;
  com: ScalarVector;
  inertia: ScalarVector;
  mass: number;
  immovable: boolean | undefined;
  rotationLocked: boolean | undefined;
  worldFriction: number;
  objectFriction: number | undefined;
  filterA: number | null | undefined;
  filterB: number | null | undefined;
  kind: string | undefined;
  overlapRecovery: boolean | undefined;
  worldRecovery: boolean | undefined;
  suppressWorldFaces: boolean | undefined;
  suppressSelfSentinel: boolean | undefined;
  suppressJointConstraints: boolean | undefined;
  mechanics: CollisionBody["mechanics"];
  ignoreWorldCollisions: boolean | undefined;
}
function scalarVector(value: Vector3): ScalarVector {
  return { source: value, x: value.x, y: value.y, z: value.z };
}
function sameScalarVector(old: ScalarVector, value: Vector3): boolean {
  return (
    old.source === value &&
    Object.is(old.x, value.x) &&
    Object.is(old.y, value.y) &&
    Object.is(old.z, value.z)
  );
}
/** Producer-sealed noncars can compare the complete scalar response directly.
 * A moving body must have no joint. Fixed props ignore their own inactive joint
 * until wake, when the mobility check forces fresh ancestry validation. */
function sameSealedResponse(
  old: SealedResponseInput,
  body: CollisionBody,
): boolean {
  const { state, properties } = body;
  return (
    old.state === state &&
    old.properties === properties &&
    old.hulls === body.hulls &&
    Object.is(old.px, state.position.x) &&
    Object.is(old.py, state.position.y) &&
    Object.is(old.pz, state.position.z) &&
    Object.is(old.qx, state.orientation.x) &&
    Object.is(old.qy, state.orientation.y) &&
    Object.is(old.qz, state.orientation.z) &&
    Object.is(old.qw, state.orientation.w) &&
    sameScalarVector(old.velocity, state.velocity) &&
    sameScalarVector(old.omega, state.angularVelocity) &&
    sameScalarVector(old.com, properties.centerOfMass) &&
    sameScalarVector(old.inertia, properties.inertia) &&
    Object.is(old.mass, properties.mass) &&
    Object.is(old.immovable, properties.immovable) &&
    Object.is(old.rotationLocked, properties.rotationLocked) &&
    Object.is(old.worldFriction, properties.worldFriction) &&
    Object.is(old.objectFriction, properties.objectFriction) &&
    Object.is(old.filterA, body.filterA) &&
    Object.is(old.filterB, body.filterB) &&
    Object.is(old.kind, body.kind) &&
    Object.is(old.overlapRecovery, body.overlapRecovery) &&
    Object.is(old.worldRecovery, body.worldRecovery) &&
    Object.is(old.suppressWorldFaces, body.suppressWorldFaces) &&
    Object.is(old.suppressSelfSentinel, body.suppressSelfSentinel) &&
    Object.is(old.suppressJointConstraints, body.suppressJointConstraints) &&
    old.mechanics === body.mechanics &&
    Object.is(old.ignoreWorldCollisions, body.mechanics?.ignoreWorldCollisions)
  );
}
function sealedResponseInput(body: CollisionBody): SealedResponseInput {
  const { state, properties } = body;
  return {
    state,
    properties,
    hulls: body.hulls,
    px: state.position.x,
    py: state.position.y,
    pz: state.position.z,
    qx: state.orientation.x,
    qy: state.orientation.y,
    qz: state.orientation.z,
    qw: state.orientation.w,
    velocity: scalarVector(state.velocity),
    omega: scalarVector(state.angularVelocity),
    com: scalarVector(properties.centerOfMass),
    inertia: scalarVector(properties.inertia),
    mass: properties.mass,
    immovable: properties.immovable,
    rotationLocked: properties.rotationLocked,
    worldFriction: properties.worldFriction,
    objectFriction: properties.objectFriction,
    filterA: body.filterA,
    filterB: body.filterB,
    kind: body.kind,
    overlapRecovery: body.overlapRecovery,
    worldRecovery: body.worldRecovery,
    suppressWorldFaces: body.suppressWorldFaces,
    suppressSelfSentinel: body.suppressSelfSentinel,
    suppressJointConstraints: body.suppressJointConstraints,
    mechanics: body.mechanics,
    ignoreWorldCollisions: body.mechanics?.ignoreWorldCollisions,
  };
}
type CollisionBody = HullBody & {
  kind?: string;
  shape?: OptionalShape;
  joint?: Partial<RigidJoint> & { parent: RigidBody };
  filterA?: number | null;
  filterB?: number | null;
  overlapRecovery?: boolean;
  overlapDetected?: boolean;
  worldRecovery?: boolean;
  worldOverlapDetected?: boolean;
  suppressWorldFaces?: boolean;
  suppressSelfSentinel?: boolean;
  suppressJointConstraints?: boolean;
  mechanics?: { ignoreWorldCollisions?: boolean };
};
function shapeValues(body: CollisionBody, visit: Visit) {
  visit(body);
  visit(body.kind);
  visit(body.hulls);
  visit(body.hulls.length);
  // Only producer-owned, deeply frozen local geometry can use identity here.
  // Mutable cars, crush/debris and custom hulls retain the complete value walk.
  if (!hasImmutableCollisionHulls(body.hulls))
    for (const value of body.hulls) hull(value, visit);
  const shape = body.shape;
  visit(shape);
  if (!shape) return;
  visit(shape.type);
  visit(shape.tag);
  visit(shape.bounds);
  if (shape.bounds) {
    numbers(shape.bounds.min, visit);
    numbers(shape.bounds.max, visit);
  }
  numbers(shape.center, visit);
  visit(shape.radius);
  visit(shape.radiusSquared);
  if (shape.hull) hull(shape.hull, visit);
  visit(shape.endpoints);
  if (shape.endpoints) {
    visit(shape.endpoints.length);
    for (const endpoint of shape.endpoints) numbers(endpoint, visit);
  }
  numbers(shape.edge, visit);
}
function motionValues(
  body: CollisionBody,
  visit: Visit,
  ancestry: RigidBody[],
  response = false,
) {
  const { state, properties } = body;
  visit(state);
  visit(properties);
  vector(state.velocity, visit);
  vector(state.angularVelocity, visit);
  vector(properties.centerOfMass, visit);
  vector(properties.inertia, visit);
  visit(properties.mass);
  visit(properties.immovable);
  visit(properties.rotationLocked);
  visit(properties.worldFriction);
  visit(properties.objectFriction);
  visit(body.kind);
  visit(body.filterA);
  visit(body.filterB);
  visit(body.overlapRecovery);
  if (!response) visit(body.overlapDetected);
  visit(body.worldRecovery);
  if (!response) visit(body.worldOverlapDetected);
  visit(body.suppressWorldFaces);
  visit(body.suppressSelfSentinel);
  visit(body.suppressJointConstraints);
  visit(body.mechanics);
  visit(body.mechanics?.ignoreWorldCollisions);
  // Reuse scratch storage; no ancestry arrays are allocated on valid checks.
  let current: RigidBody = body,
    length = 0;
  ancestry.length = 0;
  while (!ancestry.includes(current)) {
    ancestry.push(current);
    visit(current);
    const joint = (current as CollisionBody).joint;
    visit(joint);
    visit(joint?.parent);
    if (joint) {
      visit(joint.type);
      visit(joint.quickHinge);
      vector(joint.childAnchor, visit);
      vector(joint.parentAnchor, visit);
      vector(joint.childAxis, visit);
      vector(joint.parentAxis, visit);
      vector(joint.translationAxis, visit);
      visit(joint.translationTravel);
      if (response) {
        visit(joint.allowNearBoundary);
        visit(joint.planeLimits);
        visit(joint.planeLimits?.length);
        for (const limit of joint.planeLimits ?? []) {
          vector(limit.childDirection, visit);
          vector(limit.parentNormal, visit);
        }
        for (const basis of [joint.hingeBasis, joint.translationTransverse]) {
          visit(basis);
          for (const axis of basis ?? []) vector(axis, visit);
        }
      }
      const parent = joint.parent;
      visit(parent.state);
      poseNumbers(parent.state.position, visit);
      poseNumbers(parent.state.orientation, visit);
      vector(parent.state.velocity, visit);
      vector(parent.state.angularVelocity, visit);
      visit(parent.properties);
      vector(parent.properties.centerOfMass, visit);
      vector(parent.properties.inertia, visit);
      visit(parent.properties.immovable);
      visit(parent.properties.rotationLocked);
    }
    length++;
    if (!joint) break;
    current = joint.parent;
  }
  visit(length);
}
interface PoseGeometry {
  shapeToken: CorrectionToken;
  token: CorrectionToken;
  hulls: CollisionHull[];
  hullBounds: Box3[];
  bounds: Box3;
  complete: boolean;
  provider?: CorrectionBoundsProvider;
  providerBounds?: Box3;
}
interface BodyEntry {
  shape: ExactValues;
  oldPose: ExactValues;
  nextPose: ExactValues;
  motion: ExactValues;
  ancestry: RigidBody[];
  response: ExactValues;
  pairGeometry: ExactValues;
  pairRecovery: ExactValues;
  snapshot?: CorrectionBodySnapshot;
  geometrySnapshot?: CorrectionGeometrySnapshot;
  old?: PoseGeometry;
  next?: PoseGeometry;
  geometry?: CorrectionGeometry;
  sealedResponse?: SealedResponseInput;
}
interface PairEntry {
  a: CorrectionToken;
  b: CorrectionToken;
  result: CorrectionPairResult;
}
interface WorldEntry {
  token: CorrectionToken;
  revision: unknown;
  result: CorrectionWorldResult<unknown>;
}

/** Contact/world use: create inside step(), discard before final commitment.
 * createTick() shares weak geometry and version-checked candidate adjacency;
 * per-tick pairs/world results remain independent. The same weak endpoint owner
 * supplies broadphase bounds, dormant geometry and completed contact hulls.
 * capture() checks unversioned geometry contents as well as identities. Reuse
 * snapshots only during synchronous pure collection; recapture after callbacks,
 * solves, activation, crush, split, attachment changes or external mutations.
 * A custom provider whose mutations/inputs cannot be certified must pass false
 * to capture(), or an undefined world revision, to retain uncached behavior.
 * This helper never skips masks, native callbacks, contact preparation, solving,
 * damage, recovery flag replay, or final conservative guard decisions. */
export class CorrectionWorkingSet {
  private certificates = new WeakSet<CorrectionGeometrySnapshot>();
  private pairs = new Map<HullBody, Map<HullBody, PairEntry>>();
  private worlds = new Map<HullBody, Map<boolean, WorldEntry>>();
  private nativeWorldFeatures?: NativeWorldContactCache;
  private oldPairFeatures = new Map<
    CollisionHull,
    Map<CollisionHull, PairOldGeometry>
  >();
  private recoveryFeatures = new Map<
    CollisionHull,
    Map<CollisionHull, { centers: number[]; value: HullRecoveryGeometry }>
  >();
  private featurePairs = new Map<
    HullBody,
    Map<HullBody, PairEntry & { geometryA: object; geometryB: object }>
  >();
  constructor(
    public diagnostics?: CorrectionDiagnostics,
    private readonly bodies = new WeakMap<HullBody, BodyEntry>(),
    private readonly discoveries = new WeakMap<
      BodyBroadphase,
      RetainedPairDiscovery
    >(),
  ) {}
  /** Retain exact geometry certificates weakly, but give every tick fresh
   * contact/world maps. Contents are still checked by capture(), including
   * unversioned source mutation; no solved rows or safe fractions survive. */
  createTick(diagnostics?: CorrectionDiagnostics): CorrectionWorkingSet {
    return new CorrectionWorkingSet(diagnostics, this.bodies, this.discoveries);
  }
  private count(key: keyof CorrectionDiagnostics, amount = 1) {
    if (this.diagnostics)
      this.diagnostics[key] = (this.diagnostics[key] ?? 0) + amount;
  }
  private entry(body: HullBody): BodyEntry {
    let entry = this.bodies.get(body);
    if (!entry) {
      entry = {
        shape: new ExactValues(),
        oldPose: new ExactValues(),
        nextPose: new ExactValues(),
        motion: new ExactValues(),
        response: new ExactValues(),
        pairGeometry: new ExactValues(),
        pairRecovery: new ExactValues(),
        ancestry: [],
      };
      this.bodies.set(body, entry);
    }
    return entry;
  }
  /** Response inputs, not derived NEXT slots/detection accumulation. A fresh
   * candidate or repeated overlap detection is not a new physical response.
   * Includes unversioned shape edits and every ordinary joint solver field. */
  responseInput(body: HullBody): CorrectionToken {
    const entry = this.entry(body),
      shaped = body as CollisionBody;
    const sealed =
      shaped.kind === "noncar" &&
      (body.properties.immovable || shaped.joint === undefined) &&
      shaped.shape === undefined &&
      hasImmutableCollisionHulls(body.hulls);
    if (
      sealed &&
      entry.sealedResponse &&
      sameSealedResponse(entry.sealedResponse, shaped)
    )
      return entry.response.token;
    entry.shape.update((visit) => shapeValues(shaped, visit));
    entry.response.update((visit) => {
      visit(entry.shape.token);
      poseNumbers(body.state.position, visit);
      poseNumbers(body.state.orientation, visit);
      motionValues(shaped, visit, entry.ancestry, true);
    });
    entry.sealedResponse = sealed ? sealedResponseInput(shaped) : undefined;
    return entry.response.token;
  }
  /** Geometry validity excludes velocities, friction and joint ancestry. They
   * affect response/candidate production, not these already-written poses. */
  captureGeometry(
    body: HullBody,
    cacheable = true,
  ): CorrectionGeometrySnapshot {
    this.count("geometryValidityChecks");
    const entry = this.entry(body),
      shaped = body as CollisionBody;
    cacheable &&=
      !shaped.shape ||
      shaped.shape.type === "BOX" ||
      shaped.shape.type === "LINE" ||
      shaped.shape.type === "SPHERE";
    entry.shape.update((visit) => shapeValues(shaped, visit), !cacheable);
    entry.oldPose.update((visit) => {
      visit(entry.shape.token);
      visit(body.state);
      poseNumbers(body.state.position, visit);
      poseNumbers(body.state.orientation, visit);
    });
    entry.nextPose.update((visit) => {
      visit(entry.shape.token);
      visit(body.state);
      visit(body.state.predictedPosition !== undefined);
      visit(body.state.predictedOrientation !== undefined);
      poseNumbers(body.state.predictedPosition ?? body.state.position, visit);
      poseNumbers(
        body.state.predictedOrientation ?? body.state.orientation,
        visit,
      );
    });
    const old = entry.geometrySnapshot;
    if (
      !old ||
      old.shapeToken !== entry.shape.token ||
      old.oldPoseToken !== entry.oldPose.token ||
      old.nextPoseToken !== entry.nextPose.token ||
      old.cacheable !== cacheable
    )
      entry.geometrySnapshot = {
        body,
        shapeToken: entry.shape.token,
        oldPoseToken: entry.oldPose.token,
        nextPoseToken: entry.nextPose.token,
        cacheable,
      };
    this.certificates.add(entry.geometrySnapshot!);
    return entry.geometrySnapshot!;
  }
  /** A geometry snapshot may be borrowed within one synchronous pure collection.
   * Recapture it after any pose/shape/provider callback mutation. Motion and
   * detection flags are always inspected freshly for pair-result validity. */
  capture(
    body: HullBody,
    cacheable = true,
    geometrySnapshot?: CorrectionGeometrySnapshot,
  ): CorrectionBodySnapshot {
    this.count("validityChecks");
    const geometry =
        geometrySnapshot && cacheable
          ? geometrySnapshot
          : this.captureGeometry(body, cacheable),
      entry = this.entry(body);
    this.checkBody(body, geometry);
    const motionChanged = entry.motion.update(
      (visit) => motionValues(body as CollisionBody, visit, entry.ancestry),
      !geometry.cacheable,
    );
    const old = entry.snapshot;
    if (
      !old ||
      old.shapeToken !== geometry.shapeToken ||
      old.oldPoseToken !== geometry.oldPoseToken ||
      old.nextPoseToken !== geometry.nextPoseToken ||
      motionChanged ||
      old.cacheable !== geometry.cacheable
    ) {
      this.count("validityChanges");
      entry.snapshot = { ...geometry, token: {} };
    }
    this.certificates.add(entry.snapshot!);
    return entry.snapshot!;
  }
  /** Transform source vertices once per endpoint. Broadphase and narrowphase
   * share this storage; full planes are materialized only on geometry(). */
  private poseGeometry(
    body: HullBody,
    snapshot: CorrectionGeometrySnapshot,
    predicted: boolean,
  ): PoseGeometry {
    const entry = this.entry(body),
      token = predicted ? snapshot.nextPoseToken : snapshot.oldPoseToken,
      old = predicted ? entry.next : entry.old;
    if (snapshot.cacheable && old?.token === token) return old;
    const position = predicted
        ? (body.state.predictedPosition ?? body.state.position)
        : body.state.position,
      orientation = predicted
        ? (body.state.predictedOrientation ?? body.state.orientation)
        : body.state.orientation;
    const hulls = body.hulls.map(
      (source) =>
        ({
          vertices: source.vertices.map((point) =>
            point.clone().applyQuaternion(orientation).add(position),
          ),
          vertexOrder: source.vertexOrder,
          edges: source.edges,
          faces: [],
          localHull: source,
          position: position.clone(),
          orientation: orientation.clone(),
        }) as CollisionHull,
    );
    this.count(
      "boundsVertexTransforms",
      body.hulls.reduce((n, h) => n + h.vertices.length, 0),
    );
    const boxes = hulls.map(hullBounds),
      bounds = new Box3();
    for (const box of boxes) bounds.union(box);
    const value: PoseGeometry = {
      token,
      shapeToken: snapshot.shapeToken,
      hulls,
      hullBounds: boxes,
      bounds,
      complete: false,
    };
    if (predicted) entry.next = value;
    else entry.old = value;
    return value;
  }
  /** Polygonal broadphase bounds only. Analytic/custom providers must keep
   * using geometry(..., provider); their bounds need not follow hull vertices. */
  bounds(body: HullBody, snapshot = this.captureGeometry(body)): Box3 {
    this.checkBody(body, snapshot);
    const entry = this.entry(body);
    const old = this.poseGeometry(body, snapshot, false),
      next = this.poseGeometry(body, snapshot, true);
    const cached = entry.geometry;
    if (
      cached?.old === old.hulls &&
      cached.next === next.hulls &&
      cached.oldBounds === old.bounds &&
      cached.nextBounds === next.bounds
    ) {
      this.count("boundsHits");
      return cached.bounds;
    }
    // Keep the same aggregate record used by geometry(). No second bounds
    // cache, transformed vertices or shape owner competes with this snapshot.
    this.count("boundsBuilds");
    entry.geometry = {
      old: old.hulls,
      next: next.hulls,
      oldHullBounds: old.hullBounds,
      nextHullBounds: next.hullBounds,
      oldBounds: old.bounds,
      nextBounds: next.bounds,
      bounds: old.bounds.clone().union(next.bounds),
    };
    return entry.geometry.bounds;
  }
  private completePlanes(value: PoseGeometry) {
    if (value.complete) this.count("geometryHits");
    else {
      for (const hull of value.hulls) {
        const position = hull.position!,
          orientation = hull.orientation!;
        hull.faces = hull.localHull!.faces.map((face) => {
          const normal = face.normal.clone().applyQuaternion(orientation);
          return {
            normal,
            constant: face.constant + normal.dot(position),
            indices: face.indices,
          };
        });
      }
      value.complete = true;
      this.count("geometryTransforms", value.hulls.length);
    }
  }
  /** Borrow only the transformed vertices, planes and polygon boxes. The
   * final trajectory may differ from both state slots after a solve or world
   * clamp. Check the actual sampled pose and re-read mutable source geometry. */
  guardEndpoint(body: HullBody, pose: GuardPose, predicted: boolean) {
    const entry = this.bodies.get(body);
    if (!entry?.geometrySnapshot?.cacheable) return;
    const value = predicted ? entry.next : entry.old;
    const hull = value?.hulls[0];
    if (!value || !hull) return;
    const p = hull.position!,
      q = hull.orientation!;
    if (
      !Object.is(p.x, pose.position.x) ||
      !Object.is(p.y, pose.position.y) ||
      !Object.is(p.z, pose.position.z) ||
      !Object.is(q.x, pose.orientation.x) ||
      !Object.is(q.y, pose.orientation.y) ||
      !Object.is(q.z, pose.orientation.z) ||
      !Object.is(q.w, pose.orientation.w)
    )
      return;
    entry.shape.update((visit) => shapeValues(body as CollisionBody, visit));
    if (value.shapeToken !== entry.shape.token) return;
    this.completePlanes(value);
    return { hulls: value.hulls, bounds: value.hullBounds };
  }
  geometry(
    body: HullBody,
    snapshot: CorrectionGeometrySnapshot = this.capture(body),
    boundsForPose?: CorrectionBoundsProvider,
  ): CorrectionGeometry {
    this.checkBody(body, snapshot);
    const entry = this.entry(body);
    const sample = (predicted: boolean): PoseGeometry => {
      const value = this.poseGeometry(body, snapshot, predicted);
      this.completePlanes(value);
      if (
        boundsForPose &&
        (value.provider !== boundsForPose || !value.providerBounds)
      ) {
        value.provider = boundsForPose;
        value.providerBounds = boundsForPose(
          body,
          predicted
            ? (body.state.predictedPosition ?? body.state.position)
            : body.state.position,
          predicted
            ? (body.state.predictedOrientation ?? body.state.orientation)
            : body.state.orientation,
          value.hulls,
        );
      }
      return value;
    };
    const old = sample(false),
      next = sample(true),
      oldBounds = boundsForPose ? old.providerBounds! : old.bounds,
      nextBounds = boundsForPose ? next.providerBounds! : next.bounds;
    if (
      entry.geometry?.old === old.hulls &&
      entry.geometry.next === next.hulls &&
      entry.geometry.oldBounds === oldBounds &&
      entry.geometry.nextBounds === nextBounds
    )
      return entry.geometry;
    return (entry.geometry = {
      old: old.hulls,
      next: next.hulls,
      oldHullBounds: old.hullBounds,
      nextHullBounds: next.hullBounds,
      oldBounds,
      nextBounds,
      bounds: oldBounds.clone().union(nextBounds),
    });
  }
  /** Relative OLD vertex arrays and inside flags depend on the validated OLD
   * hull endpoints only. A real response can change NEXT without changing them.
   * Selection/callbacks/new endpoints/roots and all solver state stay live. */
  pairOldGeometry(
    oldA: CollisionHull,
    oldB: CollisionHull,
    cacheable: boolean,
  ): PairOldGeometry {
    this.count("pairOldGeometryTests");
    if (!cacheable) return collectPairOldGeometry(oldA, oldB);
    const old = this.oldPairFeatures.get(oldA)?.get(oldB);
    if (old) {
      this.count("pairOldGeometryHits");
      return old;
    }
    const value = collectPairOldGeometry(oldA, oldB);
    let partners = this.oldPairFeatures.get(oldA);
    if (!partners) this.oldPairFeatures.set(oldA, (partners = new Map()));
    partners.set(oldB, value);
    return value;
  }
  /** OLD transformed hulls come from this working set's validated endpoint
   * storage. Their identities change on source-shape or OLD-pose edits, but
   * remain stable when response only changes velocity or NEXT. Keep geometry
   * only; recoverHullOverlap still selects rows using live point velocities. */
  recoveryGeometry(
    oldA: CollisionHull,
    oldB: CollisionHull,
    centerA: Vector3,
    centerB: Vector3,
    cacheable: boolean,
  ): HullRecoveryGeometry {
    this.count("pairRecoveryGeometryTests");
    if (!cacheable)
      return collectHullRecoveryGeometry(oldA, oldB, centerA, centerB);
    const old = this.recoveryFeatures.get(oldA)?.get(oldB);
    if (
      old &&
      Object.is(old.centers[0], centerA.x) &&
      Object.is(old.centers[1], centerA.y) &&
      Object.is(old.centers[2], centerA.z) &&
      Object.is(old.centers[3], centerB.x) &&
      Object.is(old.centers[4], centerB.y) &&
      Object.is(old.centers[5], centerB.z)
    ) {
      this.count("pairRecoveryGeometryHits");
      return old.value;
    }
    const value = collectHullRecoveryGeometry(oldA, oldB, centerA, centerB);
    let partners = this.recoveryFeatures.get(oldA);
    if (!partners) this.recoveryFeatures.set(oldA, (partners = new Map()));
    partners.set(oldB, {
      centers: [
        centerA.x,
        centerA.y,
        centerA.z,
        centerB.x,
        centerB.y,
        centerB.z,
      ],
      value,
    });
    return value;
  }
  /** Pure pair emission inputs differ from solver/response inputs. Ordinary
   * CCD consumes endpoint geometry only. OLD-overlap recovery additionally
   * reads live point velocities/COM and attachment ancestry (HW427f20). */
  pairFeatureInput(
    body: HullBody,
    snapshot: CorrectionGeometrySnapshot,
    recovery: boolean,
  ): CorrectionToken {
    this.checkBody(body, snapshot);
    const entry = this.entry(body);
    const values = recovery ? entry.pairRecovery : entry.pairGeometry;
    values.update((visit) => {
      visit(snapshot.shapeToken);
      visit(snapshot.oldPoseToken);
      visit(snapshot.nextPoseToken);
      visit(recovery);
      if (!recovery) return;
      vector(body.state.velocity, visit);
      vector(body.state.angularVelocity, visit);
      vector(body.properties.centerOfMass, visit);
      // Same-attachment recovery suppresses rows, so ancestry is an emission
      // input even when a joint change leaves the endpoint pose unchanged.
      let current: RigidBody = body;
      entry.ancestry.length = 0;
      while (!entry.ancestry.includes(current)) {
        entry.ancestry.push(current);
        visit(current);
        const parent = (current as CollisionBody).joint?.parent;
        visit(parent);
        if (!parent) break;
        current = parent;
      }
    }, !snapshot.cacheable);
    return values.token;
  }
  /** Raw geometry rows only; callers recheck masks/mobility/direct joints and
   * prepare/solve fresh copies. Recovery must be enabled for BOTH endpoint
   * certificates whenever either polygon body requests the recovery branch. */
  pairFeatures(
    a: HullBody,
    b: HullBody,
    snapshotA: CorrectionGeometrySnapshot,
    snapshotB: CorrectionGeometrySnapshot,
    recovery: boolean,
    emit: () => CorrectionPairResult,
  ): CorrectionPairResult {
    const tokenA = this.pairFeatureInput(a, snapshotA, recovery),
      tokenB = this.pairFeatureInput(b, snapshotB, recovery),
      old = this.featurePairs.get(a)?.get(b);
    this.count("pairTests");
    this.count("pairFeatureTests");
    if (
      snapshotA.cacheable &&
      snapshotB.cacheable &&
      old?.a === tokenA &&
      old.b === tokenB
    ) {
      this.count("pairHits");
      this.count("pairFeatureHits");
      return old.result;
    }
    if (old)
      this.count(
        old.geometryA !== snapshotA || old.geometryB !== snapshotB
          ? "pairGeometryInvalidations"
          : "pairRecoveryInvalidations",
      );
    const result = emit();
    let partners = this.featurePairs.get(a);
    if (!partners) this.featurePairs.set(a, (partners = new Map()));
    partners.set(b, {
      a: tokenA,
      b: tokenB,
      geometryA: snapshotA,
      geometryB: snapshotB,
      result,
    });
    return result;
  }
  nativeWorld(
    body: HullBody,
    geometry: CorrectionGeometrySnapshot,
    center: Vector3,
    recovery: boolean,
    surfaces: readonly Surface[],
    emit: () => NativeWorldContactResult,
  ): NativeWorldContactResult {
    this.checkBody(body, geometry);
    const cache = (this.nativeWorldFeatures ??= new NativeWorldContactCache());
    cache.diagnostics = this.diagnostics;
    return cache.get(body, geometry, center, recovery, surfaces, emit);
  }
  discoverPairs<Body extends BroadphaseBody>(
    index: BodyBroadphase,
    bodies: readonly Body[],
    bounds: readonly Box3[],
    versions: readonly object[],
    diagnostics?: BodyBroadphaseDiagnostics & PairDiscoveryDiagnostics,
    incident?: ReadonlySet<Body>,
  ): [number, number][] {
    let discovery = this.discoveries.get(index);
    if (!discovery)
      this.discoveries.set(
        index,
        (discovery = new RetainedPairDiscovery(index)),
      );
    return discovery.pairs(bodies, bounds, versions, diagnostics, incident);
  }
  pair(
    a: HullBody,
    b: HullBody,
    snapshotA: CorrectionBodySnapshot,
    snapshotB: CorrectionBodySnapshot,
    emit: () => CorrectionPairResult,
  ): CorrectionPairResult {
    this.checkBody(a, snapshotA);
    this.checkBody(b, snapshotB);
    this.count("pairTests");
    const old = this.pairs.get(a)?.get(b);
    if (
      snapshotA.cacheable &&
      snapshotB.cacheable &&
      old?.a === snapshotA.token &&
      old.b === snapshotB.token
    ) {
      this.count("pairHits");
      return old.result;
    }
    const result = emit();
    let partners = this.pairs.get(a);
    if (!partners) this.pairs.set(a, (partners = new Map()));
    partners.set(b, { a: snapshotA.token, b: snapshotB.token, result });
    return result;
  }
  world<T>(
    body: HullBody,
    snapshot: CorrectionBodySnapshot,
    worldRevision: unknown,
    refine: boolean,
    collect: () => T,
  ): CorrectionWorldResult<T> {
    this.checkBody(body, snapshot);
    this.count("worldTests");
    const old = this.worlds.get(body)?.get(refine);
    if (
      snapshot.cacheable &&
      worldRevision !== undefined &&
      old?.token === snapshot.token &&
      Object.is(old.revision, worldRevision)
    ) {
      this.count("worldHits");
      return old.result as CorrectionWorldResult<T>;
    }
    const value = collect(),
      result = {
        value,
        position: (body.state.predictedPosition ?? body.state.position).clone(),
        orientation: (
          body.state.predictedOrientation ?? body.state.orientation
        ).clone(),
      };
    let modes = this.worlds.get(body);
    if (!modes) this.worlds.set(body, (modes = new Map()));
    modes.set(refine, {
      token: snapshot.token,
      revision: worldRevision,
      result,
    });
    return result;
  }
  private checkBody(body: HullBody, snapshot: CorrectionGeometrySnapshot) {
    if (snapshot.body !== body || !this.certificates.has(snapshot))
      throw new Error("Correction snapshot belongs to a different body/set");
  }
}
