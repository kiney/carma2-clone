import type { CollisionHull } from "./geometry";

interface Point {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}
interface Bounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}
interface Motion {
  length: number;
  travel: number;
  turn: number;
}
interface Entry extends Bounds, Motion {
  slot: number;
}
interface Node extends Bounds, Motion {
  start: number;
  end: number;
  left?: Node;
  right?: Node;
}
export interface EdgeFeatureDiagnostics {
  queries: number;
  edgesVisited: number;
  candidates: number;
  potentialEdges?: number;
}
const empty = (): Bounds => ({
  minX: Infinity,
  minY: Infinity,
  minZ: Infinity,
  maxX: -Infinity,
  maxY: -Infinity,
  maxZ: -Infinity,
});
function include(bounds: Bounds, point: Point | undefined): boolean {
  if (
    !point ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    !Number.isFinite(point.z)
  )
    return false;
  bounds.minX = Math.min(bounds.minX, point.x);
  bounds.minY = Math.min(bounds.minY, point.y);
  bounds.minZ = Math.min(bounds.minZ, point.z);
  bounds.maxX = Math.max(bounds.maxX, point.x);
  bounds.maxY = Math.max(bounds.maxY, point.y);
  bounds.maxZ = Math.max(bounds.maxZ, point.z);
  return true;
}
function union(bounds: Bounds, other: Bounds) {
  bounds.minX = Math.min(bounds.minX, other.minX);
  bounds.minY = Math.min(bounds.minY, other.minY);
  bounds.minZ = Math.min(bounds.minZ, other.minZ);
  bounds.maxX = Math.max(bounds.maxX, other.maxX);
  bounds.maxY = Math.max(bounds.maxY, other.maxY);
  bounds.maxZ = Math.max(bounds.maxZ, other.maxZ);
}
function length(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
}
function motion(a: Point, b: Point, c: Point, d: Point): Motion {
  return {
    length: length(a, b),
    travel: length(a, c),
    turn: Math.hypot(
      d.x - c.x - (b.x - a.x),
      d.y - c.y - (b.y - a.y),
      d.z - c.z - (b.z - a.z),
    ),
  };
}
function center(entry: Entry, axis: number): number {
  return axis === 0
    ? entry.minX * 0.5 + entry.maxX * 0.5
    : axis === 1
      ? entry.minY * 0.5 + entry.maxY * 0.5
      : entry.minZ * 0.5 + entry.maxZ * 0.5;
}
function compare(a: Entry, b: Entry, axis: number): number {
  return center(a, axis) - center(b, axis) || a.slot - b.slot;
}
/** In-place median selection: no recursively sorted/sliced copies. A bounded
 * partition budget uses an equal-count split if an adversarial ordering stalls;
 * balance and conservative bounds do not depend on obtaining the exact median.
 */
function partition(entries: Entry[], start: number, end: number, axis: number) {
  const middle = (start + end) >>> 1;
  let low = start,
    high = end - 1;
  for (let budget = 32; low < high && budget > 0; budget--) {
    const pivot = entries[(low + high) >>> 1];
    let left = low,
      right = high;
    while (left <= right) {
      while (compare(entries[left], pivot, axis) < 0) left++;
      while (compare(entries[right], pivot, axis) > 0) right--;
      if (left <= right) {
        const swap = entries[left];
        entries[left++] = entries[right];
        entries[right--] = swap;
      }
    }
    if (middle <= right) high = right;
    else if (middle >= left) low = left;
    else break;
  }
  return middle;
}
function build(entries: Entry[], start: number, end: number): Node {
  const bounds = empty();
  let length = 0,
    travel = 0,
    turn = 0;
  for (let i = start; i < end; i++) {
    const entry = entries[i];
    union(bounds, entry);
    length = Math.max(length, entry.length);
    travel = Math.max(travel, entry.travel);
    turn = Math.max(turn, entry.turn);
  }
  const node: Node = { ...bounds, length, travel, turn, start, end };
  if (end - start <= 8) return node;
  const x = bounds.maxX - bounds.minX,
    y = bounds.maxY - bounds.minY,
    z = bounds.maxZ - bounds.minZ;
  const axis = x >= y && x >= z ? 0 : y >= z ? 1 : 2;
  const middle = partition(entries, start, end, axis);
  node.left = build(entries, start, middle);
  node.right = build(entries, middle, end);
  return node;
}
function ordered(a: number, b: number): number {
  return a - b;
}

/** A bound on the separation of numerically accepted solver lines, in addition
 * to geometric AABB overlap. The solver drops a at relative 1e-12 and accepts
 * projected line parameters without a coplanarity check. Its accepted normal
 * has |e x c(t)|^2 >= 1e-7. Thus a dropped/root-rounding residual contributes
 * |p(t)|/|e x c(t)|, and projection roundoff contributes O(eps F EH / |n| +
 * eps F (EH)^2 / |n|^2). These are edge/motion scales, not the hull's extent^3.
 * 512 eps covers the scalar subtraction/cross/dot/root/projection operations;
 * ill-conditioned or overflowing bounds return Infinity and retain the node.
 */
function solverPadding(
  bounds: Bounds,
  query: Bounds,
  staticLength: number,
  movingLength: number,
  travel: number,
  turn: number,
): number {
  const relative = Math.hypot(
      Math.max(
        Math.abs(query.minX - bounds.maxX),
        Math.abs(query.maxX - bounds.minX),
      ),
      Math.max(
        Math.abs(query.minY - bounds.maxY),
        Math.abs(query.maxY - bounds.minY),
      ),
      Math.max(
        Math.abs(query.minZ - bounds.maxZ),
        Math.abs(query.maxZ - bounds.minZ),
      ),
    ),
    // Difference-of-directions rounding also applies when the computed turn is
    // zero; the exact four-point expression can retain a small residual.
    direction = movingLength + turn,
    product = staticLength * direction,
    arithmetic = 512 * Number.EPSILON,
    normal = Math.sqrt(1e-7) - arithmetic * product;
  if (!(normal > Math.sqrt(1e-7) * 0.5)) return Infinity;
  const coefficient = Math.max(
      1e-30,
      staticLength *
        (travel * turn +
          relative * turn +
          travel * movingLength +
          relative * movingLength),
    ),
    dropped = Math.min(staticLength * travel * turn, 1e-12 * coefficient),
    ratio = product / normal,
    padding =
      (dropped + arithmetic * coefficient) / normal +
      arithmetic * (relative + travel) * (1 + ratio + ratio * ratio);
  return Number.isFinite(padding) ? padding + Number.MIN_VALUE : Infinity;
}
function intersects(a: Bounds, b: Bounds, padding: number): boolean {
  return (
    a.minX <= b.maxX + padding &&
    a.maxX >= b.minX - padding &&
    a.minY <= b.maxY + padding &&
    a.maxY >= b.minY - padding &&
    a.minZ <= b.maxZ + padding &&
    a.maxZ >= b.minZ - padding
  );
}

/** Conservative candidate discovery only. The quadratic feature solver remains
 * authoritative. Moving endpoints linearly interpolate inside their four-point
 * bounds; no source sweep extension belongs to the moving-edge feature family.
 * Small authored hulls use scalar scans; larger hulls share a median BVH across
 * their edge queries. Duplicate edges retain their distinct authored slots. */
export class EdgeFeatureIndex {
  private readonly all: number[];
  private readonly exceptional: number[] = [];
  private readonly bounds = { ...empty(), length: 0, travel: 0, turn: 0 };
  private readonly entries: Entry[] = [];
  private readonly root?: Node;
  private readonly swept: boolean;
  private readonly stack: Node[] = [];
  private sharedPadding = 0;
  private readonly queryBounds = empty();
  private readonly queryMotion: Motion = { length: 0, travel: 0, turn: 0 };
  constructor(
    vertices: readonly Point[],
    edges: readonly (readonly [number, number])[],
    nextVertices?: readonly Point[],
  ) {
    this.swept = nextVertices !== undefined;
    this.all = edges.map((_, slot) => slot);
    edges.forEach(([a, b], slot) => {
      const bounds = empty();
      if (
        !Number.isInteger(a) ||
        !Number.isInteger(b) ||
        !include(bounds, vertices[a]) ||
        !include(bounds, vertices[b]) ||
        (nextVertices &&
          (!include(bounds, nextVertices[a]) ||
            !include(bounds, nextVertices[b])))
      ) {
        this.exceptional.push(slot);
        return;
      }
      union(this.bounds, bounds);
      const movement = motion(
        vertices[a],
        vertices[b],
        nextVertices?.[a] ?? vertices[a],
        nextVertices?.[b] ?? vertices[b],
      );
      this.bounds.length = Math.max(this.bounds.length, movement.length);
      this.bounds.travel = Math.max(this.bounds.travel, movement.travel);
      this.bounds.turn = Math.max(this.bounds.turn, movement.turn);
      this.entries.push({ ...bounds, ...movement, slot });
    });
    if (this.entries.length > 16)
      this.root = build(this.entries, 0, this.entries.length);
  }
  query(
    oldStart: Point,
    oldEnd: Point,
    newStart: Point = oldStart,
    newEnd: Point = oldEnd,
    diagnostics?: EdgeFeatureDiagnostics,
  ): number[] {
    if (diagnostics) {
      diagnostics.queries++;
      diagnostics.potentialEdges =
        (diagnostics.potentialEdges ?? 0) + this.all.length;
    }
    const query = this.queryBounds;
    query.minX = query.minY = query.minZ = Infinity;
    query.maxX = query.maxY = query.maxZ = -Infinity;
    if (
      !include(query, oldStart) ||
      !include(query, oldEnd) ||
      !include(query, newStart) ||
      !include(query, newEnd)
    )
      return this.fallback(diagnostics);
    const extent = Math.max(
      Math.max(query.maxX, this.bounds.maxX) -
        Math.min(query.minX, this.bounds.minX),
      Math.max(query.maxY, this.bounds.maxY) -
        Math.min(query.minY, this.bounds.minY),
      Math.max(query.maxZ, this.bounds.maxZ) -
        Math.min(query.minZ, this.bounds.minZ),
    );
    const magnitude = Math.max(
      Math.abs(query.minX),
      Math.abs(query.minY),
      Math.abs(query.minZ),
      Math.abs(query.maxX),
      Math.abs(query.maxY),
      Math.abs(query.maxZ),
      Math.abs(this.bounds.minX),
      Math.abs(this.bounds.minY),
      Math.abs(this.bounds.minZ),
      Math.abs(this.bounds.maxX),
      Math.abs(this.bounds.maxY),
      Math.abs(this.bounds.maxZ),
    );
    // The feature kernel supports one static edge. Queries with both families
    // moving, and nonfinite/overflow-prone arithmetic, retain every authored slot.
    if (
      this.entries.length &&
      (!Number.isFinite(extent) ||
        extent > 1e4 ||
        magnitude > 1e12 ||
        (this.swept &&
          (oldStart.x !== newStart.x ||
            oldStart.y !== newStart.y ||
            oldStart.z !== newStart.z ||
            oldEnd.x !== newEnd.x ||
            oldEnd.y !== newEnd.y ||
            oldEnd.z !== newEnd.z)))
    )
      return this.fallback(diagnostics);
    const queryMotion = this.queryMotion;
    queryMotion.length = length(oldStart, oldEnd);
    queryMotion.travel = length(oldStart, newStart);
    queryMotion.turn = Math.hypot(
      newEnd.x - newStart.x - (oldEnd.x - oldStart.x),
      newEnd.y - newStart.y - (oldEnd.y - oldStart.y),
      newEnd.z - newStart.z - (oldEnd.z - oldStart.z),
    );
    // The global motion maxima also bound every subtree. In an ordinary
    // car-sized query the allowance is tiny, so compute it only once. A wide
    // or ill-conditioned bound is refined per node using the same formula.
    this.sharedPadding = this.padding(this.bounds, queryMotion);
    const result = this.exceptional.slice();
    if (diagnostics) diagnostics.edgesVisited += this.exceptional.length;
    if (this.root) {
      const stack = this.stack;
      stack.push(this.root);
      while (stack.length) {
        const node = stack.pop()!;
        if (!this.intersects(node, queryMotion)) continue;
        if (node.left) {
          stack.push(node.left, node.right!);
        } else
          this.inspect(node.start, node.end, queryMotion, result, diagnostics);
      }
    } else
      this.inspect(0, this.entries.length, queryMotion, result, diagnostics);
    result.sort(ordered);
    if (diagnostics) diagnostics.candidates += result.length;
    return result;
  }
  private fallback(diagnostics?: EdgeFeatureDiagnostics): number[] {
    if (diagnostics) {
      diagnostics.edgesVisited += this.all.length;
      diagnostics.candidates += this.all.length;
    }
    return this.all.slice();
  }
  private padding(entry: Bounds & Motion, queryMotion: Motion): number {
    return this.swept
      ? solverPadding(
          entry,
          this.queryBounds,
          queryMotion.length,
          entry.length,
          entry.travel,
          entry.turn,
        )
      : solverPadding(
          entry,
          this.queryBounds,
          entry.length,
          queryMotion.length,
          queryMotion.travel,
          queryMotion.turn,
        );
  }
  private intersects(entry: Bounds & Motion, queryMotion: Motion): boolean {
    const padding =
      this.sharedPadding <= 0.005
        ? this.sharedPadding
        : this.padding(entry, queryMotion);
    return intersects(this.queryBounds, entry, padding);
  }
  private inspect(
    start: number,
    end: number,
    queryMotion: Motion,
    result: number[],
    diagnostics?: EdgeFeatureDiagnostics,
  ) {
    for (let i = start; i < end; i++) {
      const entry = this.entries[i];
      if (diagnostics) diagnostics.edgesVisited++;
      if (this.intersects(entry, queryMotion)) result.push(entry.slot);
    }
  }
}

export function createEdgeFeatureIndex(
  vertices: readonly Point[],
  edges: readonly (readonly [number, number])[],
  nextVertices?: readonly Point[],
): EdgeFeatureIndex {
  return new EdgeFeatureIndex(vertices, edges, nextVertices);
}
interface CachedIndex {
  index: EdgeFeatureIndex;
  vertices: number[];
  edges: number[];
  immutable: boolean;
}
const cachedIndices = new WeakMap<CollisionHull, CachedIndex>();
function isImmutable(hull: CollisionHull): boolean {
  return (
    Object.isFrozen(hull) &&
    Object.isFrozen(hull.vertices) &&
    hull.vertices.every(Object.isFrozen) &&
    Object.isFrozen(hull.edges) &&
    hull.edges.every(Object.isFrozen)
  );
}
/** Frozen graphs use O(1) identity lookup. Unversioned mutable/custom graphs
 * compare coordinates and authored slots in O(V+E), rebuilding the BVH only
 * when data actually changes. Object.seal alone does not make scalars immutable.
 */
export function getHullEdgeFeatureIndex(hull: CollisionHull): EdgeFeatureIndex {
  const cached = cachedIndices.get(hull);
  if (cached?.immutable) return cached.index;
  if (
    cached &&
    cached.vertices.length === 3 * hull.vertices.length &&
    cached.edges.length === 2 * hull.edges.length
  ) {
    let unchanged = true;
    for (let i = 0; i < hull.vertices.length; i++) {
      const point = hull.vertices[i];
      if (
        !Object.is(point.x, cached.vertices[3 * i]) ||
        !Object.is(point.y, cached.vertices[3 * i + 1]) ||
        !Object.is(point.z, cached.vertices[3 * i + 2])
      ) {
        unchanged = false;
        break;
      }
    }
    if (unchanged)
      for (let i = 0; i < hull.edges.length; i++) {
        if (
          !Object.is(hull.edges[i][0], cached.edges[2 * i]) ||
          !Object.is(hull.edges[i][1], cached.edges[2 * i + 1])
        ) {
          unchanged = false;
          break;
        }
      }
    if (unchanged) {
      cached.immutable = isImmutable(hull);
      return cached.index;
    }
  }
  const index = createEdgeFeatureIndex(hull.vertices, hull.edges);
  cachedIndices.set(hull, {
    index,
    vertices: hull.vertices.flatMap((point) => [point.x, point.y, point.z]),
    edges: hull.edges.flatMap((edge) => [edge[0], edge[1]]),
    immutable: isImmutable(hull),
  });
  return index;
}
