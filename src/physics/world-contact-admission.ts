import { pointVelocity, type Contact, type ContactImpact } from "./contact";

/** Require a true shared finite edge on one actor. The caller chooses
 * the angle limit for simultaneous contacts or consecutive retries. */
function continuousEdge(
  x: NonNullable<Contact["sourceSurface"]>,
  y: NonNullable<Contact["sourceSurface"]>,
  minAlignment: number,
) {
  const actorX = x.source?.actor ?? x.actor;
  const actorY = y.source?.actor ?? y.actor;
  if (
    !actorX ||
    actorX !== actorY ||
    Math.abs(x.normal.dot(y.normal)) < minAlignment
  )
    return undefined;
  const first = [x.a, x.b, x.c],
    second = [y.a, y.b, y.c];
  const shared: { first: number; second: number }[] = [];
  for (let i = 0; i < 3; i++) {
    const j = second.findIndex(
      (v, index) =>
        !shared.some((pair) => pair.second === index) &&
        first[i].distanceToSquared(v) <= 1e-12,
    );
    if (j >= 0) shared.push({ first: i, second: j });
  }
  if (shared.length !== 2) return undefined;
  const origin = first[shared[0].first];
  const edge = first[shared[1].first].clone().sub(origin);
  if (edge.lengthSq() <= 1e-12) return undefined;
  const thirdX = first.find(
    (_, i) => !shared.some((pair) => pair.first === i),
  )!;
  const thirdY = second.find(
    (_, i) => !shared.some((pair) => pair.second === i),
  )!;
  // Compare the third vertices in the plane perpendicular to the shared edge.
  // Same-side overlapping triangles must not erase an independent contact.
  const sideX = edge.clone().cross(thirdX.clone().sub(origin));
  const sideY = edge.clone().cross(thirdY.clone().sub(origin));
  if (!(sideX.dot(sideY) < 0)) return undefined;
  return { origin, edge, thirdY };
}

/** Same local finite surface neighborhood. Coplanar behavior stays unchanged;
 * only proven shallow shared-edge adjacency broadens the previous predicate.
 * Different walls in a narrow gap remain independent constraints. */
function sameSurfacePatch(a: Contact, b: Contact): boolean {
  const x = a.sourceSurface,
    y = b.sourceSurface;
  if (!x || !y || x.owner || y.owner) return false;
  if (x === y) return true;
  return (
    (Math.abs(x.normal.dot(y.normal)) > 1 - 1e-8 &&
      Math.abs(x.normal.dot(y.a.clone().sub(x.a))) <= 1e-6) ||
    !!continuousEdge(x, y, Math.cos((5 * Math.PI) / 180))
  );
}

const QUIET_SPEED = 0.012;
const MAX_CREST_GAP = QUIET_SPEED * 0.04;

/** A small separating impulse on a terrain crest can sweep the hull back
 * across that same edge from below. The next local retry then pushes it
 * back into its support. Retain the support only for this immediate reverse
 * crossing. Final swept commitment still tests every edge.
 *
 * The 0.012 quiet-speed ceiling bounds both motion and the OLD edge gap
 * over one 40 ms prediction. The 30 degree terrain limit is a browser
 * policy for this retry only. Single-pass seam admission stays at 5 degrees. */
export function reversesCrestSupport(
  row: Contact,
  previous: readonly ContactImpact[],
): boolean {
  const surface = row.sourceSurface;
  if (
    row.sourceType !== 0 ||
    row.b ||
    !surface ||
    surface.owner ||
    !row.worldFeature
  )
    return false;
  for (const support of previous) {
    const floor = support.sourceSurface;
    if (
      support.a !== row.a ||
      support.b ||
      support.sourceType !== 1 ||
      !support.solverAccepted ||
      !(support.normalImpulse > 0) ||
      !floor ||
      floor.owner ||
      !support.worldFeature ||
      support.worldFeature.hullIndex !== row.worldFeature.hullIndex ||
      Math.abs(support.normal.dot(floor.normal)) < 1 - 1e-6 ||
      support.normal.dot(row.normal) >= -0.95 ||
      support.point.distanceToSquared(row.point) >= 0.0045
    )
      continue;
    const seam = continuousEdge(floor, surface, Math.cos(Math.PI / 6));
    if (!seam) continue;
    const { origin, edge, thirdY } = seam;
    // The neighbor must slope away from the support side, and this hit
    // must be on the shared finite edge, not another edge of the triangle.
    if (thirdY.clone().sub(origin).dot(support.normal) >= 0) continue;
    const offset = row.point.clone().sub(origin);
    const along = offset.dot(edge) / edge.lengthSq();
    if (
      along < 0 ||
      along > 1 ||
      offset.addScaledVector(edge, -along).lengthSq() > MAX_CREST_GAP ** 2
    )
      continue;
    const velocity = pointVelocity(row.a.state, row.a.properties, row.point);
    if (
      velocity.lengthSq() <= QUIET_SPEED ** 2 &&
      velocity.dot(support.normal) > 0 &&
      velocity.dot(row.normal) < 0
    )
      return true;
  }
  return false;
}

/** Native reduction already treats nearby opposed feature rows as one contact
 * (squared OLD-point distance .0045). Restrict that spatial fallback to one
 * plane patch: distinct levers and independent walls survive.
 * This policy belongs to the browser's sampled trajectory, not the C2 solver. */
export function conflictingWorldEncounter(a: Contact, b: Contact): boolean {
  if (
    a.a !== b.a ||
    a.b !== b.b ||
    a.normal.dot(b.normal) >= -0.95 ||
    !sameSurfacePatch(a, b)
  )
    return false;
  const x = a.worldFeature,
    y = b.worldFeature;
  if (
    x &&
    y &&
    x.hullIndex === y.hullIndex &&
    x.vertexIndex !== undefined &&
    y.vertexIndex !== undefined &&
    x.vertexIndex >= 0 &&
    y.vertexIndex >= 0 &&
    x.vertexIndex === y.vertexIndex
  )
    return true;
  return a.point.distanceToSquared(b.point) < 0.0045;
}

/** Samples describe successive encounters, not simultaneous opposing supports.
 * Admit the earliest local encounter before splitting by normal direction.
 * Caller still uses ALL crossings to constrain the final committed trajectory. */
export function admitSampledWorldContacts<T extends Contact>(
  rows: readonly T[],
): T[] {
  const admitted: T[] = [];
  for (const row of [...rows].sort(
    (a, b) => (a.worldFeature?.fraction ?? 0) - (b.worldFeature?.fraction ?? 0),
  )) {
    if (!admitted.some((other) => conflictingWorldEncounter(row, other)))
      admitted.push(row);
  }
  return admitted;
}

/** The sampled path takes precedence over its full-tick chord only where the
 * two disagree about the SAME local encounter. Never compare their fractions:
 * a chord can report the later upward crossing of an arc that first went down.
 * Equal normals at separate levers are not interchangeable torque constraints. */
export function mergeWorldContacts(
  native: readonly Contact[],
  sampled: readonly Contact[],
  encounters: readonly Contact[] = sampled,
): Contact[] {
  const retained = native.filter(
    (row) => !encounters.some((other) => conflictingWorldEncounter(row, other)),
  );
  return [
    ...retained,
    ...sampled.filter(
      (row) =>
        !retained.some(
          (other) =>
            other.a === row.a &&
            other.b === row.b &&
            other.normal.dot(row.normal) > 1 - 1e-8 &&
            other.point.distanceToSquared(row.point) < 0.0005,
        ),
    ),
  ];
}
