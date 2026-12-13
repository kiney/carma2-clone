import { Vector3 } from "three";
import type { CollisionHull } from "./geometry";
import { hullEdgeDirections, projectHullAxis } from "./sat-directions";

const AXIS_LENGTH_SQUARED_MINIMUM = 1e-12;

/** Exact continuous SAT for fixed orientations and linear translation. Each
 * axis contributes two strict depth inequalities; intersecting their temporal
 * intervals catches complete crossings with clear endpoints. OLD overlap
 * admission and wire/native-feature handling remain the caller's policy. */
export function translationHullFraction(
  aWorldOld: CollisionHull,
  bWorldOld: CollisionHull,
  deltaA: Vector3,
  deltaB: Vector3,
  depthLimit: number,
): number {
  if (
    !aWorldOld.faces.length ||
    !bWorldOld.faces.length ||
    !(aWorldOld.vertexOrder?.length ?? aWorldOld.vertices.length) ||
    !(bWorldOld.vertexOrder?.length ?? bWorldOld.vertices.length)
  )
    return 1;
  if (!(Number.isFinite(depthLimit) && depthLimit >= 0)) return 0;
  const relativeX = deltaB.x - deltaA.x,
    relativeY = deltaB.y - deltaA.y,
    relativeZ = deltaB.z - deltaA.z;
  const projections = new Float64Array(4);
  let enter = 0,
    leave = 1,
    axes = 0,
    invalid = false;
  const inequality = (value: number, rate: number): boolean => {
    if (!Number.isFinite(value) || !Number.isFinite(rate)) {
      // Invalid arithmetic cannot establish an unchecked trajectory as clear.
      invalid = true;
      return false;
    }
    if (rate === 0) return value > 0;
    const boundary = -value / rate;
    if (rate > 0) enter = Math.max(enter, boundary);
    else leave = Math.min(leave, boundary);
    return enter < leave;
  };
  const visit = (x: number, y: number, z: number): boolean => {
    const squared = x * x + y * y + z * z;
    if (!Number.isFinite(squared)) {
      invalid = true;
      return false;
    }
    if (squared < AXIS_LENGTH_SQUARED_MINIMUM) return true;
    const scale = 1 / Math.sqrt(squared);
    x *= scale;
    y *= scale;
    z *= scale;
    axes++;
    projectHullAxis(aWorldOld, x, y, z, projections, 0);
    projectHullAxis(bWorldOld, x, y, z, projections, 2);
    const al = projections[0],
      ah = projections[1],
      bl = projections[2],
      bh = projections[3],
      rate = relativeX * x + relativeY * y + relativeZ * z;
    if (
      !Number.isFinite(al) ||
      !Number.isFinite(ah) ||
      !Number.isFinite(bl) ||
      !Number.isFinite(bh) ||
      !Number.isFinite(rate)
    ) {
      invalid = true;
      return false;
    }
    return (
      inequality(ah - bl - depthLimit, -rate) &&
      inequality(bh - al - depthLimit, rate)
    );
  };
  for (const hull of [aWorldOld, bWorldOld])
    for (const face of hull.faces)
      if (!visit(face.normal.x, face.normal.y, face.normal.z))
        return invalid ? 0 : 1;
  const a = hullEdgeDirections(aWorldOld),
    b = hullEdgeDirections(bWorldOld);
  for (let ai = 0; ai < a.count * 3; ai += 3) {
    const ax = a.values[ai],
      ay = a.values[ai + 1],
      az = a.values[ai + 2];
    for (let bi = 0; bi < b.count * 3; bi += 3) {
      const bx = b.values[bi],
        by = b.values[bi + 1],
        bz = b.values[bi + 2];
      if (!visit(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx))
        return invalid ? 0 : 1;
    }
  }
  return axes && enter < leave ? Math.max(0, enter) : 1;
}

/** A one-sided whole-phase clearance certificate. The caller supplies global
 * OLD-orientation envelopes in world-distance units, including every angular
 * excursion and any pose discontinuity. Failure means "unknown", not contact.
 * Any witness direction suffices, so edge-cross construction is unnecessary. */
export function certifiedHullSeparation(
  aOld: CollisionHull,
  bOld: CollisionHull,
  relativeDelta: Vector3,
  rotationAllowanceA: number,
  rotationAllowanceB: number,
): boolean {
  if (
    !(aOld.vertexOrder?.length ?? aOld.vertices.length) ||
    !(bOld.vertexOrder?.length ?? bOld.vertices.length) ||
    !Number.isFinite(rotationAllowanceA) ||
    !Number.isFinite(rotationAllowanceB) ||
    rotationAllowanceA < 0 ||
    rotationAllowanceB < 0
  )
    return false;
  const allowance = rotationAllowanceA + rotationAllowanceB;
  const projections = new Float64Array(4);
  const witness = (x: number, y: number, z: number): boolean => {
    const squared = x * x + y * y + z * z;
    if (!Number.isFinite(squared) || squared < AXIS_LENGTH_SQUARED_MINIMUM)
      return false;
    const inverse = 1 / Math.sqrt(squared);
    x *= inverse;
    y *= inverse;
    z *= inverse;
    projectHullAxis(aOld, x, y, z, projections, 0);
    projectHullAxis(bOld, x, y, z, projections, 2);
    const al = projections[0],
      ah = projections[1],
      bl = projections[2],
      bh = projections[3],
      travel = relativeDelta.x * x + relativeDelta.y * y + relativeDelta.z * z;
    if (
      !Number.isFinite(al) ||
      !Number.isFinite(ah) ||
      !Number.isFinite(bl) ||
      !Number.isFinite(bh) ||
      !Number.isFinite(travel) ||
      !Number.isFinite(allowance)
    )
      return false;
    const scale = Math.max(
      1,
      Math.abs(al),
      Math.abs(ah),
      Math.abs(bl),
      Math.abs(bh),
      Math.abs(travel),
      allowance,
    );
    const pad = 1e-9 + 64 * Number.EPSILON * scale;
    return (
      Math.max(bl - ah + Math.min(0, travel), al - bh + Math.min(0, -travel)) >
      allowance + pad
    );
  };
  const centerDelta = new Vector3();
  for (const [hull, sign] of [
    [bOld, 1],
    [aOld, -1],
  ] as const) {
    const count = hull.vertexOrder?.length ?? hull.vertices.length;
    for (let index = 0; index < count; index++)
      centerDelta.addScaledVector(
        hull.vertices[hull.vertexOrder?.[index] ?? index],
        sign / count,
      );
  }
  if (witness(centerDelta.x, centerDelta.y, centerDelta.z)) return true;
  for (const hull of [aOld, bOld])
    for (const face of hull.faces)
      if (witness(face.normal.x, face.normal.y, face.normal.z)) return true;
  return witness(1, 0, 0) || witness(0, 1, 0) || witness(0, 0, 1);
}
