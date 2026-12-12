import {
  solveNormalConstraints,
  type NormalConstraintSolution,
} from "./normal-solver";
import { Quaternion, Vector3 } from "three";
import { isNativePedBoneBody } from "./sphere-body";
import {
  buildJointConstraints,
  applyJointConstraintImpulses,
  jointConstraintImpacts,
  projectQuickHingeVelocities,
  selectQuickHinges,
} from "./joint";
import type { RigidJoint, JointConstraintImpact } from "./joint";
export type { JointConstraintImpact } from "./joint";

/** Actor origin and solver-frame orientation; velocities refer to the COM. */
export interface RigidState {
  position: Vector3;
  orientation: Quaternion;
  velocity: Vector3;
  angularVelocity: Vector3; // World coordinates.
  /** Candidate actor transform after advancing the original 40 ms step. */
  predictedPosition?: Vector3;
  predictedOrientation?: Quaternion;
}

export interface RigidProperties {
  mass: number;
  inertia: Vector3; // Diagonal body inertia, mass * model-unit squared.
  centerOfMass: Vector3;
  objectFriction?: number; // Original default is 0.4.
  worldFriction: number;
  rotationLocked?: boolean;
  /** Native dormant object/world anchor: no velocity response until activated. */
  immovable?: boolean;
}

export interface RigidBody {
  state: RigidState;
  properties: RigidProperties;
}

export interface Contact {
  a: RigidBody;
  b?: RigidBody;
  point: Vector3;
  /** Independent B solver-frame lever for candidate-frame car/car contacts. */
  pointB?: Vector3;
  normal: Vector3; // Unit world normal pointing from B toward A.
  penetration?: number;
  faceFriction?: number;
  /** Original world feature flags0=edge,1=body vertex,2=world vertex;5=pair. */
  sourceType?: number;
  sourceSurface?: import("../world").Surface;
  /** Collection provenance only: chord and sampled-arc times are not comparable. */
  worldFeature?: WorldContactFeature;
}

export interface WorldContactFeature {
  hullIndex: number;
  vertexIndex?: number;
  fraction: number;
  trajectory: "chord" | "angular";
}

export interface ContactImpact extends Contact {
  /** True only after the geometry-changing pre-apply callback accepts the solve. */
  solverAccepted?: boolean;
  normalImpulse: number;
  closingSpeed: number;
  tangentImpulse: Vector3; // World impulse applied to A.
}

/** Return false when the callback changed collision geometry and the caller
 * must recollect/re-solve this group. No contact, joint or friction impulses
 * from that solve are then applied. Individual type9 rows are also disabled. */
export type BeforeContactApply = (
  impacts: ContactImpact[],
  jointImpacts: JointConstraintImpact[],
) => void | boolean;

// Independently expressed rigid-body equations. Original HW impact branch:
// 0x4bac60; impulse update: 0x4b7700; friction: 0x4c0870.
const NORMAL_BIAS = 0.01;
const IMPACT_MULTIPLIER = 1.001;
const ORIGINAL_STEP = 0.04;
const FRICTION_SCALE = 0.35;
const scratchLever = new Vector3();
const scratchTorque = new Vector3();
const scratchDelta = new Vector3();

function rotate(
  value: Vector3,
  orientation: Quaternion,
  target: Vector3,
  inverse = false,
): Vector3 {
  const sign = inverse ? -1 : 1;
  const qx = orientation.x * sign;
  const qy = orientation.y * sign;
  const qz = orientation.z * sign;
  const qw = orientation.w;
  const x = value.x,
    y = value.y,
    z = value.z;
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return target.set(
    x + qw * tx + qy * tz - qz * ty,
    y + qw * ty + qz * tx - qx * tz,
    z + qw * tz + qx * ty - qy * tx,
  );
}

function lever(
  state: RigidState,
  properties: RigidProperties,
  point: Vector3,
  target: Vector3,
): Vector3 {
  rotate(properties.centerOfMass, state.orientation, target);
  return target.negate().add(point).sub(state.position);
}

function inverseInertia(body: RigidBody, torque: Vector3, target: Vector3) {
  if (body.properties.rotationLocked || body.properties.immovable)
    return target.set(0, 0, 0);
  rotate(torque, body.state.orientation, target, true);
  const inertia = body.properties.inertia;
  target.set(target.x / inertia.x, target.y / inertia.y, target.z / inertia.z);
  return rotate(target, body.state.orientation, target);
}

export function pointVelocity(
  state: RigidState,
  properties: RigidProperties,
  point: Vector3,
  target = new Vector3(),
): Vector3 {
  lever(state, properties, point, scratchLever);
  return target
    .crossVectors(state.angularVelocity, scratchLever)
    .add(state.velocity);
}

export function applyImpulse(
  state: RigidState,
  properties: RigidProperties,
  point: Vector3,
  impulse: Vector3,
): void {
  if (properties.immovable) return;
  lever(state, properties, point, scratchLever);
  scratchTorque.crossVectors(scratchLever, impulse);
  inverseInertia({ state, properties }, scratchTorque, scratchDelta);
  state.velocity.addScaledVector(impulse, 1 / properties.mass);
  state.angularVelocity.add(scratchDelta);
}

export function inverseMass(body: RigidBody): number {
  return body.properties.immovable ? 0 : 1 / body.properties.mass;
}

interface ContactRow {
  body: RigidBody;
  direction: Vector3;
  torque: Vector3;
  angularResponse: Vector3;
}

function row(body: RigidBody, point: Vector3, direction: Vector3): ContactRow {
  const torque = lever(body.state, body.properties, point, new Vector3()).cross(
    direction,
  );
  return {
    body,
    direction,
    torque,
    angularResponse: inverseInertia(body, torque, new Vector3()),
  };
}

function coupling(a: ContactRow[], b: ContactRow[]): number {
  let value = 0;
  for (const x of a) {
    for (const y of b) {
      if (x.body.state === y.body.state) {
        value += x.direction.dot(y.direction) * inverseMass(x.body);
        value += x.torque.dot(y.angularResponse);
      }
    }
  }
  return value;
}

function restingRhs(contact: Contact): number {
  const a = contact.a.state;
  const localPoint = rotate(
    contact.point.clone().sub(a.position),
    a.orientation,
    new Vector3(),
    true,
  );
  const predictedPoint = rotate(
    localPoint,
    a.predictedOrientation ?? a.orientation,
    new Vector3(),
  ).add(a.predictedPosition ?? a.position);
  if (!contact.b) {
    const displacement = rotate(
      predictedPoint.sub(a.position),
      a.orientation,
      predictedPoint,
      true,
    ).sub(localPoint);
    const normal = rotate(contact.normal, a.orientation, new Vector3(), true);
    return Math.max(
      NORMAL_BIAS,
      NORMAL_BIAS - normal.dot(displacement) / ORIGINAL_STEP,
    );
  }
  const b = contact.b.state;
  const localB = rotate(
    (contact.pointB ?? contact.point).clone().sub(b.position),
    b.orientation,
    new Vector3(),
    true,
  );
  const predictedBPoint = rotate(
    localB,
    b.predictedOrientation ?? b.orientation,
    new Vector3(),
  ).add(b.predictedPosition ?? b.position);
  const oldRelative = rotate(
    contact.point.clone().sub(contact.pointB ?? contact.point),
    b.orientation,
    new Vector3(),
    true,
  );
  const newRelative = rotate(
    predictedPoint.sub(predictedBPoint),
    b.predictedOrientation ?? b.orientation,
    predictedPoint,
    true,
  );
  const normal = rotate(contact.normal, b.orientation, new Vector3(), true);
  return Math.max(
    NORMAL_BIAS,
    -normal.dot(newRelative.sub(oldRelative)) / ORIGINAL_STEP,
  );
}

interface FrictionBody {
  body: RigidBody;
  localLever: Vector3;
  localVelocity: Vector3;
  localOmega: Vector3;
  candidate: Quaternion;
}
interface DeferredFrictionGeometry {
  aLever: Vector3;
  bLever?: Vector3;
  normal: Vector3;
}
interface DeferredFrictionEntry extends DeferredFrictionGeometry {
  impact: ContactImpact;
  contact: ContactImpact;
}
interface DeferredFrictionContext extends DeferredFrictionGeometry {
  oldOrientations: ReadonlyMap<RigidBody, Quaternion>;
}
/** HW 4bbcb2 has 50 slots shared by the whole step. Browser retries can
 * saturate that before an unrelated body ever gets its first contact.
 * Count the first 50 uses of each state, preserving global enqueue order.
 * A pair still benefits a fresh participant even if the other has saturated.
 * Every retained row consumes at least one slot, bounding storage by 50
 * times the number of participating states. Type 14 provides world support. */
class FrictionBudget {
  private uses = new Map<RigidState, number>();
  private take(state: RigidState): boolean {
    const n = this.uses.get(state) ?? 0;
    if (n >= 50) return false;
    this.uses.set(state, n + 1);
    return true;
  }
  admit({ a, b, sourceType }: Contact): boolean {
    const first = this.take(a.state);
    if (!b || sourceType === 14 || b.state === a.state) return first;
    const second = this.take(b.state);
    return first || second;
  }
}

function eligibleForFriction(impact: ContactImpact): boolean {
  return (
    !!impact.solverAccepted &&
    impact.normalImpulse > 0 &&
    impact.sourceType !== 9 &&
    impact.sourceType !== 11
  );
}

function publishContactFlags(
  flags: Map<RigidState, number>,
  { a, b, sourceType }: Contact,
) {
  const pair = b && sourceType !== 14;
  flags.set(a.state, (flags.get(a.state) ?? 0) | (pair ? 2 : 1));
  if (pair) flags.set(b.state, (flags.get(b.state) ?? 0) | 2);
}

/** Standalone quiet passes lack a live flush. Replay the browser queue gates
 * on their accepted rows. Normal steps use the actual post-removal flags. */
export function deferredCollisionFlags(impacts: readonly ContactImpact[]) {
  const budget = new FrictionBudget(),
    flags = new Map<RigidState, number>();
  for (const impact of impacts)
    if (eligibleForFriction(impact) && budget.admit(impact))
      publishContactFlags(flags, impact);
  return flags;
}

/** HW 4ba688 flushes after local responses. Saved levers precede damage
 * callbacks, while friction reads the latest candidate basis and properties. */
export class DeferredContactFriction {
  private entries: DeferredFrictionEntry[] = [];
  private budget = new FrictionBudget();
  private flushed = false;
  overflow = 0;
  /** Records which apply a nonzero tangential impulse. */
  applied = 0;
  readonly affectedBodies = new Set<RigidBody>();
  /** Native solver-local V, initialized in the OLD basis and updated by
   * candidate-basis friction. Quiet evaluation must retain this exact cache. */
  readonly solverLocalVelocities = new Map<RigidState, Vector3>();
  /** Native +1dd world/body bits from live retained records, before slip gates. */
  readonly collisionFlagsMap = new Map<RigidState, number>();
  get queued(): number {
    return this.entries.length;
  }
  enqueue(impact: ContactImpact, geometry: DeferredFrictionGeometry): void {
    if (this.flushed)
      throw new Error("Deferred friction requires a fresh response-phase pool");
    if (!eligibleForFriction(impact)) return;
    if (!this.budget.admit(impact)) {
      this.overflow++;
      return;
    }
    this.entries.push({
      ...geometry,
      impact,
      contact: {
        ...impact,
        normal: geometry.normal,
        tangentImpulse: new Vector3(),
      },
    });
  }
  /** Commit normal-motion poses/gyro first. The old bases initialize native
   * solver-local linear velocity; accepted current bases transport friction.
   * Removed bodies are filtered without changing queue order or normal work. */
  flush(
    oldOrientations: ReadonlyMap<RigidBody, Quaternion>,
    allowedBody: (body: RigidBody) => boolean = () => true,
  ): void {
    if (this.flushed) return;
    this.flushed = true;
    for (const entry of this.entries) {
      const { contact } = entry;
      if (!allowedBody(contact.a) || (contact.b && !allowedBody(contact.b)))
        continue;
      publishContactFlags(this.collisionFlagsMap, contact);
      const bodies = contact.b ? [contact.a, contact.b] : [contact.a];
      const before = bodies.map((body) => ({
        velocity: body.state.velocity.clone(),
        omega: body.state.angularVelocity.clone(),
      }));
      const applied = resolveFriction(contact, this.solverLocalVelocities, {
        ...entry,
        oldOrientations,
      });
      entry.impact.tangentImpulse.copy(contact.tangentImpulse);
      if (contact.tangentImpulse.lengthSq() > 0) this.applied++;
      if (contact.b || applied) limitFrictionOmega(contact.a);
      if (contact.b) limitFrictionOmega(contact.b);
      bodies.forEach((body, i) => {
        if (
          !body.state.velocity.equals(before[i].velocity) ||
          !body.state.angularVelocity.equals(before[i].omega)
        )
          this.affectedBodies.add(body);
      });
    }
  }
}
function frictionBody(
  body: RigidBody,
  point: Vector3,
  velocities: Map<RigidState, Vector3>,
  deferred?: {
    localLever: Vector3;
    oldOrientations: ReadonlyMap<RigidBody, Quaternion>;
  },
): FrictionBody {
  let localVelocity = velocities.get(body.state);
  if (!localVelocity) {
    localVelocity = rotate(
      body.state.velocity,
      deferred
        ? (deferred.oldOrientations.get(body) ?? body.state.orientation)
        : body.state.orientation,
      new Vector3(),
      true,
    );
    velocities.set(body.state, localVelocity);
  }
  return {
    body,
    localVelocity,
    localLever:
      deferred?.localLever ??
      rotate(
        point.clone().sub(body.state.position),
        body.state.orientation,
        new Vector3(),
        true,
      ).sub(body.properties.centerOfMass),
    localOmega: rotate(
      body.state.angularVelocity,
      body.state.orientation,
      new Vector3(),
      true,
    ),
    candidate: deferred
      ? body.state.orientation
      : (body.state.predictedOrientation ?? body.state.orientation),
  };
}
function frictionSlip(entry: FrictionBody, leverScale = 1): Vector3 {
  return entry.localOmega
    .clone()
    .cross(entry.localLever)
    .multiplyScalar(leverScale)
    .add(entry.localVelocity)
    .applyQuaternion(entry.candidate);
}
function frictionResponse(
  entry: FrictionBody,
  worldTangent: Vector3,
): { tangent: Vector3; response: Vector3; inverseMass: number } {
  const tangent = rotate(worldTangent, entry.candidate, new Vector3(), true);
  const torque = entry.localLever.clone().cross(tangent);
  const response =
    entry.body.properties.rotationLocked || entry.body.properties.immovable
      ? new Vector3()
      : torque.clone().divide(entry.body.properties.inertia);
  return {
    tangent,
    response,
    inverseMass: inverseMass(entry.body) + torque.dot(response),
  };
}
function frictionApply(
  entry: FrictionBody,
  worldTangent: Vector3,
  tangent: Vector3,
  response: Vector3,
  magnitude: number,
): void {
  entry.body.state.velocity.addScaledVector(
    worldTangent,
    magnitude * inverseMass(entry.body),
  );
  entry.localVelocity.addScaledVector(
    tangent,
    magnitude * inverseMass(entry.body),
  );
  entry.body.state.angularVelocity.addScaledVector(
    rotate(response, entry.body.state.orientation, new Vector3()),
    magnitude,
  );
}
function limitFrictionOmega(body: RigidBody): void {
  const rotationSquared =
    body.state.angularVelocity.lengthSq() * 0.0015999999595806003;
  if (rotationSquared > 2.464900016784668) {
    body.state.angularVelocity.divideScalar(
      2 * Math.sqrt(rotationSquared) * 0.6369426250457764,
    );
  }
}
function resolveFriction(
  contact: ContactImpact,
  velocities: Map<RigidState, Vector3>,
  deferred?: DeferredFrictionContext,
): boolean {
  if (contact.normalImpulse <= 0) return false;
  const a = frictionBody(
    contact.a,
    contact.point,
    velocities,
    deferred && {
      localLever: deferred.aLever,
      oldOrientations: deferred.oldOrientations,
    },
  );
  const b = contact.b
    ? frictionBody(
        contact.b,
        contact.pointB ?? contact.point,
        velocities,
        deferred && {
          localLever: deferred.bLever!,
          oldOrientations: deferred.oldOrientations,
        },
      )
    : undefined;
  const slip = frictionSlip(
    a,
    !b && contact.sourceType === 1 ? 1 - 0.004999999888241291 : 1,
  );
  if (b) slip.sub(frictionSlip(b));
  slip.addScaledVector(contact.normal, -slip.dot(contact.normal));
  let speed = slip.length();
  if (speed < 0.001) return false;
  const tangent = slip.multiplyScalar(-1 / speed);
  const responseA = frictionResponse(a, tangent);
  const responseB = b ? frictionResponse(b, tangent) : undefined;
  let effectiveInverseMass =
    responseA.inverseMass + (responseB?.inverseMass ?? 0);
  if (!b) {
    const normal = rotate(
      contact.normal,
      a.body.state.orientation,
      new Vector3(),
      true,
    );
    const normalSpin = a.localOmega.dot(normal);
    if (
      Math.abs(normalSpin) < 0.10000000149011612 &&
      a.localOmega.dot(responseA.response) < 0 &&
      a.body.state.velocity.lengthSq() < 0.001
    ) {
      a.localOmega.addScaledVector(normal, -normalSpin);
      rotate(
        a.localOmega,
        a.body.state.orientation,
        a.body.state.angularVelocity,
      );
      responseA.response.set(0, 0, 0);
      speed = a.localVelocity.length();
      if (speed < 0.001) return false;
      responseA.tangent.copy(a.localVelocity).multiplyScalar(-1 / speed);
      tangent.copy(responseA.tangent).applyQuaternion(a.candidate);
      effectiveInverseMass = inverseMass(a.body);
    }
  }
  if (Math.abs(effectiveInverseMass) <= 0.0001) return false;
  const friction = b
    ? (1 + (a.body.properties.objectFriction ?? 0.4)) *
      (1 + (b.body.properties.objectFriction ?? 0.4))
    : (1 + a.body.properties.worldFriction) * (contact.faceFriction ?? 1);
  const magnitude = Math.min(
    speed / effectiveInverseMass,
    Math.max(0, FRICTION_SCALE * contact.normalImpulse * friction),
  );
  contact.tangentImpulse.copy(tangent).multiplyScalar(magnitude);
  frictionApply(a, tangent, responseA.tangent, responseA.response, magnitude);
  if (b && responseB)
    frictionApply(
      b,
      tangent,
      responseB.tangent,
      responseB.response,
      -magnitude,
    );
  return true;
}

/** C2 clips opening speeds to zero. Opposed contacts can then force a light
 * body to accelerate its much heavier neighbor while already separating.
 * The work of each impulse is lambda times its mean normal velocity, with
 * K lambda = rhs + residual. Allow the usual bias and the work of an
 * isolated opening row. A failed partial solve can also support only the
 * opening side of a squeeze, leaving the incoming contact unresolved. */
function needsSignedProjection(
  speeds: number[],
  matrix: number[][],
  rhs: number[],
  solution: NormalConstraintSolution,
): boolean {
  let excess = 0;
  for (let i = 0; i < speeds.length; i++) {
    const speed = speeds[i];
    const delta = rhs[i] + solution.residuals[i];
    if (
      solution.status === "numerical-failure" &&
      speed < -NORMAL_BIAS &&
      speed + delta < -NORMAL_BIAS
    )
      return true;
    const impulse = solution.impulses[i];
    if (!impulse) continue;
    excess += impulse * (speed + 0.5 * (delta - NORMAL_BIAS));
    if (speed > 0 && matrix[i][i] > 0)
      excess -= (speed * NORMAL_BIAS) / matrix[i][i];
  }
  return excess > 0;
}

/**
 * Resolve one connected contact group. Positions/orientations are not changed.
 * The original rest branch measures solver-to-candidate transform drift rather
 * than arbitrary penetration. Its fixed factor 25 is retained regardless of dt.
 * Optional joints add signed anchor/hinge rows and angular limits to the same
 * matrix. Friction retains candidate-frame transport and original world modes.
 */
export function resolveContacts(
  contacts: Contact[],
  _dt = ORIGINAL_STEP,
  joints: RigidJoint[] = [],
  beforeApply?: BeforeContactApply,
  deferredFriction?: DeferredContactFriction,
  onNormalSolve?: (solution: NormalConstraintSolution) => void,
): ContactImpact[] {
  if (!contacts.length && !joints.length) return [];
  // C2's hidden quick-hinge rows are already satisfied before it measures
  // closing speeds. Full bilateral rows below implement the same projected
  // normal response by Schur equivalence, including impulses on the partner.
  selectQuickHinges(joints);
  for (const joint of joints)
    if (joint.quickHinge) projectQuickHingeVelocities(joint);
  const relative = new Vector3();
  const otherVelocity = new Vector3();
  const normalSpeeds = new Array<number>(contacts.length);
  let opening = false;
  const impacts: ContactImpact[] = contacts.map((contact, i) => {
    pointVelocity(
      contact.a.state,
      contact.a.properties,
      contact.point,
      relative,
    );
    if (contact.b)
      relative.sub(
        pointVelocity(
          contact.b.state,
          contact.b.properties,
          contact.pointB ?? contact.point,
          otherVelocity,
        ),
      );
    const speed = contact.normal.dot(relative);
    normalSpeeds[i] = speed;
    opening ||= speed > 0;
    return {
      ...contact,
      point: contact.point.clone(),
      pointB: contact.pointB?.clone(),
      normal: contact.normal.clone(),
      normalImpulse: 0,
      closingSpeed: Math.max(0, -speed),
      tangentImpulse: new Vector3(),
    };
  });
  const jointConstraints = buildJointConstraints(joints);
  const impactBranch =
    jointConstraints.some(
      (row) => row.unilateral && (row.closingSpeed ?? 0) >= 0.001,
    ) || impacts.some((impact) => impact.closingSpeed > NORMAL_BIAS);
  const rhs = impacts.map((impact, i) => {
    if (impactBranch)
      return NORMAL_BIAS + IMPACT_MULTIPLIER * impact.closingSpeed;
    // On a spinning detached limb, endpoint drift can be large even when
    // both contact points are already separating. Use the actual normal speed
    // for support. The trajectory guard still checks the entire curved path.
    if (
      isNativePedBoneBody(impact.a) ||
      (impact.b && isNativePedBoneBody(impact.b))
    )
      return -normalSpeeds[i];
    return restingRhs(impact);
  });
  for (const row of jointConstraints)
    rhs.push(
      row.unilateral
        ? impactBranch
          ? Math.max(0.001, row.closingSpeed ?? 0)
          : (row.restRhs ?? row.rhs)
        : row.rhs,
    );
  const rows = contacts.map((contact) => {
    const values = [row(contact.a, contact.point, contact.normal)];
    if (contact.b)
      values.push(
        row(
          contact.b,
          contact.pointB ?? contact.point,
          contact.normal.clone().negate(),
        ),
      );
    return values;
  });
  const frictionGeometry = deferredFriction
    ? contacts.map(
        (contact): DeferredFrictionGeometry => ({
          aLever: rotate(
            contact.point.clone().sub(contact.a.state.position),
            contact.a.state.orientation,
            new Vector3(),
            true,
          ).sub(contact.a.properties.centerOfMass),
          bLever: contact.b
            ? rotate(
                (contact.pointB ?? contact.point)
                  .clone()
                  .sub(contact.b.state.position),
                contact.b.state.orientation,
                new Vector3(),
                true,
              ).sub(contact.b.properties.centerOfMass)
            : undefined,
          normal: contact.normal.clone(),
        }),
      )
    : undefined;
  for (const joint of jointConstraints)
    rows.push(
      joint.jacobians.map((entry) => ({
        body: entry.body,
        direction: entry.linear,
        torque: entry.angular,
        angularResponse: entry.response,
      })),
    );
  const matrix = rows.map((a) => rows.map((b) => coupling(a, b)));
  const unilateral = [
    ...contacts.map(() => true),
    ...jointConstraints.map((row) => row.unilateral),
  ];
  let solution = solveNormalConstraints(matrix, rhs, unilateral);
  if (
    impactBranch &&
    opening &&
    normalSpeeds.length > 1 &&
    needsSignedProjection(normalSpeeds, matrix, rhs, solution)
  ) {
    // Inelastic projection: every contact requires a nonnegative final
    // normal speed. An opening row can still support a subsequent load.
    // Keep joint demands and let damage see only the final impulses.
    for (let i = 0; i < normalSpeeds.length; i++) rhs[i] = -normalSpeeds[i];
    solution = solveNormalConstraints(matrix, rhs, unilateral);
  }
  onNormalSolve?.(solution);
  const normalImpulses = solution.impulses;
  for (let i = 0; i < impacts.length; i++)
    impacts[i].normalImpulse = normalImpulses[i];
  const jointImpacts = jointConstraintImpacts(
    jointConstraints,
    normalImpulses.slice(contacts.length),
    contacts.length,
  );
  if (beforeApply?.(impacts, jointImpacts) === false) return impacts;
  for (const impact of impacts) impact.solverAccepted = impact.sourceType !== 9;
  const angularDelta = new Vector3();
  for (let i = 0; i < impacts.length; i++) {
    const contact = impacts[i];
    if (contact.sourceType === 9 || contact.normalImpulse === 0) continue;
    // The original stores the lever in the contact record before its callback.
    // A split can change COM/mass/inertia without changing that saved lever.
    for (const entry of rows[i]) {
      const body = entry.body;
      body.state.velocity.addScaledVector(
        entry.direction,
        contact.normalImpulse * inverseMass(body),
      );
      inverseInertia(body, entry.torque, angularDelta);
      body.state.angularVelocity.addScaledVector(
        angularDelta,
        contact.normalImpulse,
      );
    }
  }
  applyJointConstraintImpulses(
    joints,
    jointConstraints,
    jointImpacts.map((impact) =>
      impact.sourceType === 9 ? 0 : impact.normalImpulse,
    ),
  );
  if (deferredFriction) {
    impacts.forEach((impact, i) => {
      deferredFriction.enqueue(impact, frictionGeometry![i]);
      // The friction pass normally limits spin after all retries. A severed
      // part's small inertia can generate many turns in the intervening
      // predictions. Apply the same angular rule to its summed response now,
      // keeping the linear impulse and the deferred friction queue intact.
      if (!impact.solverAccepted || !(impact.normalImpulse > 0)) return;
      const { a, b } = impact;
      if (isNativePedBoneBody(a) && a.detached && !a.properties.immovable)
        limitFrictionOmega(a);
      if (b && isNativePedBoneBody(b) && b.detached && !b.properties.immovable)
        limitFrictionOmega(b);
    });
    return impacts;
  }
  const frictionVelocities = new Map<RigidState, Vector3>();
  for (const contact of impacts) {
    if (contact.sourceType === 9 || contact.normalImpulse === 0) continue;
    const applied = resolveFriction(contact, frictionVelocities);
    if (contact.b || applied) limitFrictionOmega(contact.a);
    if (contact.b) limitFrictionOmega(contact.b);
  }
  return impacts;
}

/** Partition the contact/joint graph by shared rigid state. The world does not
 * connect separate bodies: C2 selects impact versus rest for each object group.
 * Contacts and joints retain their supplied order within each group. */
export function resolveContactGroups(
  contacts: Contact[],
  dt = ORIGINAL_STEP,
  joints: RigidJoint[] = [],
  beforeApply?: BeforeContactApply,
  deferredFriction?: DeferredContactFriction,
  onNormalSolve?: (solution: NormalConstraintSolution) => void,
): ContactImpact[] {
  const parents = new Map<RigidState, RigidState>();
  const find = (state: RigidState): RigidState => {
    const parent = parents.get(state);
    if (!parent) {
      parents.set(state, state);
      return state;
    }
    if (parent === state) return state;
    const root = find(parent);
    parents.set(state, root);
    return root;
  };
  const join = (a: RigidBody, b?: RigidBody) => {
    const root = find(a.state);
    if (b) parents.set(find(b.state), root);
  };
  for (const contact of contacts) join(contact.a, contact.b);
  for (const joint of joints) join(joint.parent, joint.child);
  const groups = new Map<
    RigidState,
    { contacts: Contact[]; joints: RigidJoint[] }
  >();
  const group = (body: RigidBody) => {
    const root = find(body.state);
    let value = groups.get(root);
    if (!value) {
      value = { contacts: [], joints: [] };
      groups.set(root, value);
    }
    return value;
  };
  for (const contact of contacts) group(contact.a).contacts.push(contact);
  for (const joint of joints) group(joint.parent).joints.push(joint);
  const results = new Map<Contact, ContactImpact>();
  for (const value of groups.values()) {
    const impacts = resolveContacts(
      value.contacts,
      dt,
      value.joints,
      beforeApply,
      deferredFriction,
      onNormalSolve,
    );
    for (let i = 0; i < impacts.length; i++)
      results.set(value.contacts[i], impacts[i]);
  }
  return contacts.map((contact) => results.get(contact)!);
}
