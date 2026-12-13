import { Box3 } from "three";

export interface BroadphaseBody {
  readonly properties: { readonly immovable?: boolean };
}

/** Per-call work counters. Omit the argument in normal runtime. */
export interface BodyBroadphaseDiagnostics {
  bodies: number;
  movable: number;
  immovable: number;
  exceptionalBounds: number;
  staticRebuilds: number;
  movingRebuilds: number;
  qualityRebuilds: number;
  boundsChanges: number;
  treeRefits: number;
  nodeTests: number;
  candidates: number;
  boundsTests: number;
  pairs: number;
}

/** Only a producer that validated every source may certify unchanged slots.
 * The revision must be the one returned after its last index call. Other users
 * of the index invalidate that certificate, including calls with no changes.
 */
export interface BodyBroadphaseUpdate {
  readonly revision: number;
  readonly changedSlots: readonly number[];
}

interface SlotSnapshot {
  body: BroadphaseBody;
  immovable: boolean;
  ordinary: boolean;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}
interface BoundsNode {
  bounds: Box3;
  indices?: number[];
  left?: BoundsNode;
  right?: BoundsNode;
  parent?: BoundsNode;
  dirty: boolean;
  span: number;
  relativeCost: number;
}
interface PersistentTree {
  root?: BoundsNode;
  leaves: Map<number, BoundsNode>;
  quality: number;
}

function ordinaryBounds(box: Box3): boolean {
  return (
    Number.isFinite(box.min.x) &&
    Number.isFinite(box.min.y) &&
    Number.isFinite(box.min.z) &&
    Number.isFinite(box.max.x) &&
    Number.isFinite(box.max.y) &&
    Number.isFinite(box.max.z) &&
    !box.isEmpty()
  );
}

function unchanged(snapshot: SlotSnapshot, box: Box3): boolean {
  return (
    Object.is(snapshot.minX, box.min.x) &&
    Object.is(snapshot.minY, box.min.y) &&
    Object.is(snapshot.minZ, box.min.z) &&
    Object.is(snapshot.maxX, box.max.x) &&
    Object.is(snapshot.maxY, box.max.y) &&
    Object.is(snapshot.maxZ, box.max.z)
  );
}

function snapshot(
  body: BroadphaseBody,
  box: Box3,
  immovable: boolean,
  ordinary: boolean,
  existing?: SlotSnapshot,
): SlotSnapshot {
  if (existing) {
    existing.body = body;
    existing.immovable = immovable;
    existing.ordinary = ordinary;
    existing.minX = box.min.x;
    existing.minY = box.min.y;
    existing.minZ = box.min.z;
    existing.maxX = box.max.x;
    existing.maxY = box.max.y;
    existing.maxZ = box.max.z;
    return existing;
  }
  return {
    body,
    immovable,
    ordinary,
    minX: box.min.x,
    minY: box.min.y,
    minZ: box.min.z,
    maxX: box.max.x,
    maxY: box.max.y,
    maxZ: box.max.z,
  };
}

function updateCost(node: BoundsNode): void {
  // Half-widths stay finite even at opposite finite extremes. Child spans
  // cannot exceed their parent's, so these ratios and aggregate stay bounded.
  const { min, max } = node.bounds;
  const span = Math.max(
    max.x * 0.5 - min.x * 0.5,
    max.y * 0.5 - min.y * 0.5,
    max.z * 0.5 - min.z * 0.5,
  );
  node.span = span;
  node.relativeCost =
    span > 0
      ? 1 +
        (node.left ? node.left.relativeCost * (node.left.span / span) : 0) +
        (node.right ? node.right.relativeCost * (node.right.span / span) : 0)
      : 1;
}

function quality(root: BoundsNode | undefined): number {
  return root?.relativeCost ?? 1;
}

/** In-place deterministic selection; median-of-five pivots bound partition work. */
function selectMedian(
  entries: number[],
  start: number,
  end: number,
  target: number,
  compare: (a: number, b: number) => number,
): void {
  const swap = (a: number, b: number) => {
    const value = entries[a];
    entries[a] = entries[b];
    entries[b] = value;
  };
  const sortSmall = (lo: number, hi: number) => {
    for (let i = lo + 1; i < hi; i++)
      for (let j = i; j > lo && compare(entries[j], entries[j - 1]) < 0; j--)
        swap(j, j - 1);
  };
  while (end - start > 5) {
    let medians = 0;
    for (let group = start; group < end; group += 5) {
      const limit = Math.min(group + 5, end);
      sortSmall(group, limit);
      swap(start + medians++, Math.floor((group + limit - 1) / 2));
    }
    const middle = start + Math.floor(medians / 2);
    selectMedian(entries, start, start + medians, middle, compare);
    const pivot = entries[middle];
    let lo = start,
      cursor = start,
      hi = end;
    while (cursor < hi) {
      const order = compare(entries[cursor], pivot);
      if (order < 0) swap(lo++, cursor++);
      else if (order > 0) swap(cursor, --hi);
      else cursor++;
    }
    if (target < lo) end = lo;
    else if (target >= hi) start = hi;
    else return;
  }
  sortSmall(start, end);
}

/** Balanced median topology built in O(K log K), retaining leaf membership. */
function buildTree(indices: number[], bounds: readonly Box3[]): PersistentTree {
  const leaves = new Map<number, BoundsNode>();
  const build = (
    start: number,
    end: number,
    parent?: BoundsNode,
  ): BoundsNode | undefined => {
    if (start === end) return undefined;
    const union = new Box3();
    for (let i = start; i < end; i++) union.union(bounds[indices[i]]);
    const node: BoundsNode = {
      bounds: union,
      parent,
      dirty: false,
      span: 0,
      relativeCost: 1,
    };
    if (end - start <= 4) {
      node.indices = indices.slice(start, end);
      for (const index of node.indices) leaves.set(index, node);
    } else {
      const extentX = union.max.x * 0.5 - union.min.x * 0.5;
      const extentY = union.max.y * 0.5 - union.min.y * 0.5;
      const extentZ = union.max.z * 0.5 - union.min.z * 0.5;
      const axis =
        extentX >= extentY && extentX >= extentZ
          ? "x"
          : extentY >= extentZ
            ? "y"
            : "z";
      const center = (index: number) =>
        bounds[index].min[axis] * 0.5 + bounds[index].max[axis] * 0.5;
      const middle = Math.floor((start + end) / 2);
      selectMedian(indices, start, end, middle, (a, b) => {
        const ca = center(a),
          cb = center(b);
        return ca < cb ? -1 : ca > cb ? 1 : a - b;
      });
      node.left = build(start, middle, node);
      node.right = build(middle, end, node);
    }
    updateCost(node);
    return node;
  };
  const root = build(0, indices.length);
  return { root, leaves, quality: quality(root) };
}

function markChanged(tree: PersistentTree, index: number): void {
  let node = tree.leaves.get(index);
  while (node && !node.dirty) {
    node.dirty = true;
    node = node.parent;
  }
}

function refit(
  node: BoundsNode | undefined,
  bounds: readonly Box3[],
  diagnostics?: BodyBroadphaseDiagnostics,
): void {
  if (!node?.dirty) return;
  if (node.indices) {
    node.bounds.makeEmpty();
    for (const index of node.indices) node.bounds.union(bounds[index]);
  } else {
    refit(node.left, bounds, diagnostics);
    refit(node.right, bounds, diagnostics);
    node.bounds.copy(node.left!.bounds).union(node.right!.bounds);
  }
  updateCost(node);
  node.dirty = false;
  if (diagnostics) diagnostics.treeRefits++;
}

/** Discovers precisely the i<j pairs selected by immovability and Box3 overlap.
 * Bounds correspond by index and remain immutable during this synchronous call.
 * No mask, attachment-root or identity deduplication semantics live here.
 * Returned pairs have the original nested-loop i-then-j order.
 *
 * Uncertified calls validate every roster slot and all six bound components.
 * A producer that has checked the complete roster may supply a revision-bound
 * changed-slot certificate to avoid repeating that scan. Identity-to-slot maps
 * select incident sources without scanning the roster, including duplicates.
 * Each tree rebuilds only when its ordinary slot membership changes or its
 * measured quality exceeds 1.75x build-time quality. Changed leaves refit first.
 * Validation is O(B), or O(changed slots) with a valid certificate; construction
 * is O(K log K). Dense output can be quadratic; sorting costs O(P log P).
 * Exceptional boxes scan eligible bodies to preserve Three's exact semantics.
 */
export class BodyBroadphase {
  private snapshots: SlotSnapshot[] = [];
  private staticTree: PersistentTree = buildTree([], []);
  private movingTree: PersistentTree = buildTree([], []);
  private ordinaryStatic = new Set<number>();
  private ordinaryMoving = new Set<number>();
  private moving = new Set<number>();
  private exceptionalStatic = new Set<number>();
  private exceptionalMoving = new Set<number>();
  private bodySlots = new Map<BroadphaseBody, Set<number>>();
  private currentRevision = 0;

  get revision(): number {
    return this.currentRevision;
  }

  pairs<Body extends BroadphaseBody>(
    bodies: readonly Body[],
    bounds: readonly Box3[],
    diagnostics?: BodyBroadphaseDiagnostics,
    incidentBodies?: ReadonlySet<Body>,
    update?: BodyBroadphaseUpdate,
  ): [number, number][] {
    if (bodies.length !== bounds.length)
      throw new Error("Body broadphase requires one bound per body");
    if (diagnostics)
      Object.assign(diagnostics, {
        bodies: bodies.length,
        movable: 0,
        immovable: 0,
        exceptionalBounds: 0,
        staticRebuilds: 0,
        movingRebuilds: 0,
        qualityRebuilds: 0,
        boundsChanges: 0,
        treeRefits: 0,
        nodeTests: 0,
        candidates: 0,
        boundsTests: 0,
        pairs: 0,
      });
    const certified =
      update?.revision === this.currentRevision &&
      this.snapshots.length === bodies.length;
    const slots = certified ? update.changedSlots : undefined;
    const checks =
      slots?.length ?? Math.max(bodies.length, this.snapshots.length);
    let rebuildStatic = false,
      rebuildMoving = false;
    for (let cursor = 0; cursor < checks; cursor++) {
      const i = slots ? slots[cursor] : cursor;
      const old = this.snapshots[i];
      const body = bodies[i];
      const box = bounds[i];
      const immovable = body ? Boolean(body.properties.immovable) : false;
      const ordinary = body ? ordinaryBounds(box) : false;
      const metadataChanged =
        !old ||
        !body ||
        old.body !== body ||
        old.immovable !== immovable ||
        old.ordinary !== ordinary;
      const boundsChanged = body && (!old || !unchanged(old, box));
      if (metadataChanged) {
        const wasStatic = Boolean(old?.ordinary && old.immovable);
        const wasMoving = Boolean(old?.ordinary && !old.immovable);
        const isStatic = Boolean(body && ordinary && immovable);
        const isMoving = Boolean(body && ordinary && !immovable);
        if (wasStatic !== isStatic) {
          rebuildStatic = true;
          if (isStatic) this.ordinaryStatic.add(i);
          else this.ordinaryStatic.delete(i);
        }
        if (wasMoving !== isMoving) {
          rebuildMoving = true;
          if (isMoving) this.ordinaryMoving.add(i);
          else this.ordinaryMoving.delete(i);
        }
        this.moving.delete(i);
        this.exceptionalStatic.delete(i);
        this.exceptionalMoving.delete(i);
        if (body && !immovable) this.moving.add(i);
        if (body && !ordinary)
          (immovable ? this.exceptionalStatic : this.exceptionalMoving).add(i);
        if (old?.body !== body) {
          if (old) {
            const previousSlots = this.bodySlots.get(old.body)!;
            previousSlots.delete(i);
            if (!previousSlots.size) this.bodySlots.delete(old.body);
          }
          if (body) {
            let currentSlots = this.bodySlots.get(body);
            if (!currentSlots)
              this.bodySlots.set(body, (currentSlots = new Set()));
            currentSlots.add(i);
          }
        }
      }
      if (boundsChanged) {
        if (diagnostics) diagnostics.boundsChanges++;
        if (ordinary && old?.ordinary && old.immovable === immovable)
          markChanged(immovable ? this.staticTree : this.movingTree, i);
      }
      if (body && (metadataChanged || boundsChanged))
        this.snapshots[i] = snapshot(body, box, immovable, ordinary, old);
    }
    this.snapshots.length = bodies.length;
    const incident: number[] | undefined = incidentBodies ? [] : undefined;
    if (incidentBodies)
      for (const body of incidentBodies)
        for (const i of this.bodySlots.get(body) ?? []) incident!.push(i);
    const updateTree = (
      tree: PersistentTree,
      entries: ReadonlySet<number>,
      rebuild: boolean,
      isStatic: boolean,
    ): PersistentTree => {
      if (!rebuild) {
        refit(tree.root, bounds, diagnostics);
        if (quality(tree.root) > tree.quality * 1.75) {
          rebuild = true;
          if (diagnostics) diagnostics.qualityRebuilds++;
        }
      }
      if (!rebuild) return tree;
      if (diagnostics) {
        if (isStatic) diagnostics.staticRebuilds++;
        else diagnostics.movingRebuilds++;
      }
      return buildTree([...entries], bounds);
    };
    this.staticTree = updateTree(
      this.staticTree,
      this.ordinaryStatic,
      rebuildStatic,
      true,
    );
    this.movingTree = updateTree(
      this.movingTree,
      this.ordinaryMoving,
      rebuildMoving,
      false,
    );
    if (diagnostics) {
      diagnostics.movable = this.moving.size;
      diagnostics.immovable = bodies.length - this.moving.size;
      diagnostics.exceptionalBounds =
        this.exceptionalMoving.size + this.exceptionalStatic.size;
    }
    const pairs: [number, number][] = [];
    const check = (source: number, target: number, movingTarget: boolean) => {
      if (incidentBodies) {
        // Either dirty endpoint may discover this pair. Let its lower dirty
        // index own it; an unchanged lower endpoint must still be discovered.
        if (
          target === source ||
          (target < source && incidentBodies.has(bodies[target]))
        )
          return;
      } else if (movingTarget && target <= source) return;
      const i = Math.min(source, target),
        j = Math.max(source, target);
      if (diagnostics) {
        diagnostics.candidates++;
        diagnostics.boundsTests++;
      }
      if (bounds[i].intersectsBox(bounds[j])) pairs.push([i, j]);
    };
    const query = (
      node: BoundsNode | undefined,
      source: number,
      movingTarget: boolean,
      ordinary: boolean,
    ) => {
      if (!node) return;
      if (ordinary) {
        if (diagnostics) diagnostics.nodeTests++;
        if (!bounds[source].intersectsBox(node.bounds)) return;
      }
      if (node.indices) {
        for (const target of node.indices) check(source, target, movingTarget);
      } else {
        query(node.left, source, movingTarget, ordinary);
        query(node.right, source, movingTarget, ordinary);
      }
    };
    for (const source of incident ?? this.moving) {
      const ordinary = this.snapshots[source].ordinary;
      const movingSource = !this.snapshots[source].immovable;
      if (movingSource) query(this.staticTree.root, source, false, ordinary);
      query(this.movingTree.root, source, true, ordinary);
      if (movingSource)
        for (const target of this.exceptionalStatic)
          check(source, target, false);
      for (const target of this.exceptionalMoving) check(source, target, true);
    }
    pairs.sort(([ai, aj], [bi, bj]) => ai - bi || aj - bj);
    if (diagnostics) diagnostics.pairs = pairs.length;
    this.currentRevision++;
    return pairs;
  }
}
