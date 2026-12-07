import { Box3 } from "three";
import type { CollisionHull } from "./geometry";

const ENDPOINT_SLACK = 0.005;
const PLANE_SLACK = 1e-5;
interface RadiusCache {
  planes: number[];
  immutable: boolean;
  radius: number | null;
}
const radiusCache = new WeakMap<CollisionHull, RadiusCache>();

// Four epsilon units cover one correctly rounded scalar operation, including
// subnormals. Unlike a relative multiplication this also rounds outward for
// negative values. Overflow deliberately invalidates the envelope.
function upward(value: number): number {
  if (!Number.isFinite(value)) return Infinity;
  return value + Math.abs(value) * (4 * Number.EPSILON) + Number.MIN_VALUE;
}
function downward(value: number): number {
  return -upward(-value);
}
type Interval = [number, number];
function add(a: Interval, b: Interval): Interval {
  return [downward(a[0] + b[0]), upward(a[1] + b[1])];
}
function multiply(a: Interval, positive: number): Interval {
  return [downward(a[0] * positive), upward(a[1] * positive)];
}
function hypotUpper3(x: number, y: number, z: number): number {
  return upward(
    Math.sqrt(upward(upward(upward(x * x) + upward(y * y)) + upward(z * z))),
  );
}
function hypotUpper(values: readonly number[]): number {
  return hypotUpper3(values[0], values[1], values[2]);
}
function finite3(point: { x: number; y: number; z: number }): boolean {
  return (
    Number.isFinite(point.x) &&
    Number.isFinite(point.y) &&
    Number.isFinite(point.z)
  );
}
// Rigid transforms share the local edge table even though their vertex arrays
// are new. Cache only the largest referenced index in immutable topology.
const maxEdgeIndices = new WeakMap<CollisionHull["edges"], number>();
function validEdgeIndices(hull: CollisionHull): boolean {
  const edges = hull.edges;
  let largest = maxEdgeIndices.get(edges);
  if (largest === undefined) {
    largest = -1;
    for (const [a, b] of edges) {
      if (!Number.isInteger(a) || a < 0 || !Number.isInteger(b) || b < 0)
        return false;
      largest = Math.max(largest, a, b);
    }
    if (Object.isFrozen(edges) && edges.every(Object.isFrozen))
      maxEdgeIndices.set(edges, largest);
  }
  return largest < hull.vertices.length;
}

interface Certificate {
  indices: number[];
  weights: number[];
}

/** Fixed-size nonnegative least-squares active set. Each proposal scans the
 * normals once, then solves at most four three-variable systems. This is only
 * a certificate proposal: interval validation below, not convergence or hull
 * topology/vertices, establishes the radius. Difficult cones fall back safely.
 */
function proposeCertificate(
  hull: CollisionHull,
  axis: number,
  sign: number,
): Certificate | undefined {
  const tx = axis === 0 ? sign : 0,
    ty = axis === 1 ? sign : 0,
    tz = axis === 2 ? sign : 0;
  let active: Certificate = { indices: [], weights: [] },
    rx = tx,
    ry = ty,
    rz = tz,
    error = 1;
  for (let iteration = 0; iteration < 24; iteration++) {
    let candidate = -1,
      improvement = 0;
    for (let i = 0; i < hull.faces.length; i++) {
      if (active.indices.includes(i)) continue;
      const n = hull.faces[i].normal,
        length = Math.hypot(n.x, n.y, n.z),
        score = (rx * n.x + ry * n.y + rz * n.z) / length;
      if (score > improvement) {
        improvement = score;
        candidate = i;
      }
    }
    if (candidate < 0) break;
    const pool = [...active.indices, candidate];
    let best = active,
      bestError = error,
      bestX = rx,
      bestY = ry,
      bestZ = rz;
    // There are at most four active candidates; no face-triple enumeration.
    for (let mask = 1; mask < 1 << pool.length; mask++) {
      const indices = pool.filter((_, i) => mask & (1 << i));
      if (indices.length > 3) continue;
      const a = hull.faces[indices[0]].normal;
      let weights: number[];
      if (indices.length === 1) {
        weights = [(tx * a.x + ty * a.y + tz * a.z) / a.lengthSq()];
      } else {
        const b = hull.faces[indices[1]].normal,
          abx = a.y * b.z - a.z * b.y,
          aby = a.z * b.x - a.x * b.z,
          abz = a.x * b.y - a.y * b.x;
        if (indices.length === 2) {
          const square = abx * abx + aby * aby + abz * abz;
          if (!(square > 0)) continue;
          weights = [
            ((ty * b.z - tz * b.y) * abx +
              (tz * b.x - tx * b.z) * aby +
              (tx * b.y - ty * b.x) * abz) /
              square,
            ((a.y * tz - a.z * ty) * abx +
              (a.z * tx - a.x * tz) * aby +
              (a.x * ty - a.y * tx) * abz) /
              square,
          ];
        } else {
          const c = hull.faces[indices[2]].normal,
            bcx = b.y * c.z - b.z * c.y,
            bcy = b.z * c.x - b.x * c.z,
            bcz = b.x * c.y - b.y * c.x,
            cax = c.y * a.z - c.z * a.y,
            cay = c.z * a.x - c.x * a.z,
            caz = c.x * a.y - c.y * a.x,
            determinant = a.x * bcx + a.y * bcy + a.z * bcz;
          if (!Number.isFinite(determinant) || determinant === 0) continue;
          weights = [
            (tx * bcx + ty * bcy + tz * bcz) / determinant,
            (tx * cax + ty * cay + tz * caz) / determinant,
            (tx * abx + ty * aby + tz * abz) / determinant,
          ];
        }
      }
      if (!weights.every((weight) => Number.isFinite(weight) && weight >= 0))
        continue;
      let x = tx,
        y = ty,
        z = tz;
      for (let i = 0; i < indices.length; i++) {
        const n = hull.faces[indices[i]].normal,
          weight = weights[i];
        x -= weight * n.x;
        y -= weight * n.y;
        z -= weight * n.z;
      }
      const proposedError = x * x + y * y + z * z;
      if (proposedError < bestError) {
        best = { indices, weights };
        bestError = proposedError;
        bestX = x;
        bestY = y;
        bestZ = z;
      }
    }
    if (best === active) break;
    active = best;
    error = bestError;
    rx = bestX;
    ry = bestY;
    rz = bestZ;
    if (error <= 1e-24) break;
  }
  return active.indices.length ? active : undefined;
}

function certifiedRadius(hull: CollisionHull): number | null {
  const cached = radiusCache.get(hull);
  if (cached?.immutable) return cached.radius;
  if (cached && cached.planes.length === hull.faces.length * 4) {
    let unchanged = true;
    for (let i = 0; i < hull.faces.length; i++) {
      const { normal, constant } = hull.faces[i];
      if (
        !Object.is(normal.x, cached.planes[4 * i]) ||
        !Object.is(normal.y, cached.planes[4 * i + 1]) ||
        !Object.is(normal.z, cached.planes[4 * i + 2]) ||
        !Object.is(constant, cached.planes[4 * i + 3])
      ) {
        unchanged = false;
        break;
      }
    }
    if (unchanged) return cached.radius;
  }
  const planes = hull.faces.flatMap((face) => [
    face.normal.x,
    face.normal.y,
    face.normal.z,
    face.constant,
  ]);
  const remember = (radius: number | null) => {
    radiusCache.set(hull, {
      planes,
      radius,
      immutable:
        Object.isFrozen(hull) &&
        Object.isFrozen(hull.faces) &&
        hull.faces.every(
          (face) => Object.isFrozen(face) && Object.isFrozen(face.normal),
        ),
    });
    return radius;
  };
  if (!planes.every(Number.isFinite)) return remember(null);
  const certificates: (Certificate | undefined)[] = [];
  for (let axis = 0; axis < 3; axis++) {
    certificates.push(proposeCertificate(hull, axis, 1));
    certificates.push(proposeCertificate(hull, axis, -1));
  }
  if (certificates.some((certificate) => !certificate)) return remember(null);
  const bounds = [0, 0, 0],
    errors = [0, 0, 0];
  for (let slot = 0; slot < 6; slot++) {
    const certificate = certificates[slot]!;
    let bound: Interval = [0, 0];
    const normal: Interval[] = [
      [0, 0],
      [0, 0],
      [0, 0],
    ];
    let predicateError = 0;
    for (let term = 0; term < certificate.indices.length; term++) {
      const face = hull.faces[certificate.indices[term]],
        weight = certificate.weights[term];
      if (weight === 0) continue;
      // The plane predicate subtracts a three-term dot product. Its double
      // arithmetic contributes a constant error and a radius-scaled error.
      const arithmetic = 8 * Number.EPSILON;
      const constant = add(
        add([face.constant, face.constant], [PLANE_SLACK, PLANE_SLACK]),
        [0, upward(arithmetic * Math.abs(face.constant))],
      );
      bound = add(bound, multiply(constant, weight));
      predicateError = upward(
        predicateError +
          upward(
            weight *
              arithmetic *
              hypotUpper([face.normal.x, face.normal.y, face.normal.z]),
          ),
      );
      for (let axis = 0; axis < 3; axis++) {
        const component = face.normal.getComponent(axis);
        normal[axis] = add(
          normal[axis],
          multiply([component, component], weight),
        );
      }
    }
    const axis = Math.floor(slot / 2),
      sign = slot % 2 ? -1 : 1;
    const residual = normal.map(([low, high], component) => {
      const target = component === axis ? sign : 0;
      return Math.max(
        Math.abs(downward(target - high)),
        Math.abs(upward(target - low)),
      );
    });
    bounds[axis] = Math.max(bounds[axis], bound[1]);
    errors[axis] = Math.max(
      errors[axis],
      upward(hypotUpper(residual) + predicateError),
    );
  }
  // |h_j| <= B_j + E_j |h| implies |h| <= |B|/(1-|E|).
  const error = hypotUpper(errors),
    denominator = downward(1 - error),
    radius = upward(hypotUpper(bounds) / denominator);
  return remember(denominator > 0 && Number.isFinite(radius) ? radius : null);
}

/** Conservative STATIC-face discovery envelope for sweepHullTriangle.
 * Keep the caller's original cell/Y traversal and ordering; null requests its
 * legacy broad candidates. This does not describe moving-owner relative CCD.
 */
export function worldFaceSweepEnvelope(
  old: CollisionHull,
  next: CollisionHull,
): Box3 | null {
  const endpoints = new Box3();
  for (const vertex of old.vertices) {
    if (!finite3(vertex)) return null;
    endpoints.expandByPoint(vertex);
  }
  if (endpoints.isEmpty() || !validEdgeIndices(old)) return null;
  // Every old edge fits inside this box. Its diagonal gives a conservative
  // recovery allowance without measuring every edge on every transformed hull.
  const edgeBound = hypotUpper3(
    endpoints.max.x - endpoints.min.x,
    endpoints.max.y - endpoints.min.y,
    endpoints.max.z - endpoints.min.z,
  );
  if (!Number.isFinite(edgeBound)) return null;
  for (const vertex of next.vertices) {
    if (!finite3(vertex)) return null;
    endpoints.expandByPoint(vertex);
  }
  const magnitude = Math.max(
    1,
    Math.abs(endpoints.min.x),
    Math.abs(endpoints.min.y),
    Math.abs(endpoints.min.z),
    Math.abs(endpoints.max.x),
    Math.abs(endpoints.max.y),
    Math.abs(endpoints.max.z),
  );
  // Recovery's clamped Float32 fraction stays in [0,1], but its plane residual
  // can grow by a half-ULP of that fraction times the old edge length.
  const allowance = upward(
    ENDPOINT_SLACK + edgeBound * 2 ** -24 + 128 * Number.EPSILON * magnitude,
  );
  endpoints.expandByScalar(allowance);
  const local = old.localHull;
  if (!local) return old.faces.length === 0 ? endpoints : null;
  if (local.faces.length === 0) return endpoints;
  if (!old.position || !next.position || !old.orientation || !next.orientation)
    return null;
  const q0 = old.orientation,
    q1 = next.orientation;
  if (
    !finite3(old.position) ||
    !finite3(next.position) ||
    !finite3(q0) ||
    !finite3(q1) ||
    !Number.isFinite(q0.w) ||
    !Number.isFinite(q1.w)
  )
    return null;
  const norm0 = q0.lengthSq(),
    norm1 = q1.lengthSq();
  if (
    Math.abs(norm0 - 1) > 64 * Number.EPSILON ||
    Math.abs(norm1 - 1) > 64 * Number.EPSILON
  )
    return null;
  // Lower-bound cos(theta/2); the absolute quaternion dot handles q and -q.
  // Near pi the inverse-frame interpolation can be singular/unbounded.
  const cosine = downward(
    Math.min(1, Math.abs(q0.dot(q1)) / Math.sqrt(norm0 * norm1)) -
      32 * Number.EPSILON,
  );
  // The permitted quaternion norm error and the vector/quaternion operations
  // perturb the inverse-frame matrices. Subtract their operation-count bound
  // from the smallest singular value, rather than padding only after inversion.
  const matrixError = 512 * Number.EPSILON,
    inverseDenominator = downward(cosine - matrixError);
  if (!(inverseDenominator > Math.sqrt(Number.EPSILON))) return null;
  const radius = certifiedRadius(local);
  if (radius === null) return null;
  const sine = upward(
      upward(Math.sqrt(upward(1 - downward(cosine * cosine)))) + matrixError,
    ),
    distance = hypotUpper3(
      next.position.x - old.position.x,
      next.position.y - old.position.y,
      next.position.z - old.position.z,
    ),
    reach = upward(
      upward(upward(radius + matrixError * magnitude) / inverseDenominator) +
        upward((0.5 * distance * sine) / inverseDenominator),
    );
  // For M=(1-t)R0^-1+tR1^-1, accepted h gives
  // w=p(t)+M^-1[h-t(1-t)(R0^-1-R1^-1)(p1-p0)].
  // ||M^-1|| <= sec(theta/2), yielding r*sec + |dp|*tan/2.
  const rounding = 128 * Number.EPSILON * Math.max(magnitude, reach);
  if (!Number.isFinite(reach + allowance + rounding)) return null;
  const inverseEnvelope = new Box3()
    .expandByPoint(old.position)
    .expandByPoint(next.position)
    .expandByScalar(upward(reach + allowance + rounding));
  return endpoints.union(inverseEnvelope);
}
