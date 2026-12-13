import type { CollisionHull } from "./geometry";

/** Exact component equality modulo sign, never an angular tolerance. In
 * particular, almost parallel edges can produce essential skew SAT witnesses.
 * Raw edge magnitudes are retained by translation SAT: its cross-length cutoff
 * is in those units, so unit-edge substitution would change small hull queries.
 * Storage belongs to one query/immutable geometry snapshot, never a live hull. */
export class SatDirections {
  values = new Float64Array(0);
  count = 0;
  private slots = new Uint32Array(0);
  private readonly component = new Float64Array(1);
  private readonly bits = new Uint32Array(this.component.buffer);

  constructor(capacity = 0) {
    this.reset(capacity);
  }

  reset(capacity: number): void {
    this.count = 0;
    if (this.values.length < capacity * 3) {
      this.values = new Float64Array(capacity * 3);
      let size = 2;
      while (size < capacity * 2) size *= 2;
      this.slots = new Uint32Array(size);
    } else this.slots.fill(0);
  }

  private hash(value: number): number {
    this.component[0] = value === 0 ? 0 : value;
    return Math.imul(this.bits[0] ^ this.bits[1], 0x9e3779b1);
  }

  /** Capacity must be reserved before visiting axes; add never allocates. */
  add(x: number, y: number, z: number): boolean {
    if (x < 0 || (x === 0 && (y < 0 || (y === 0 && z < 0)))) {
      x = -x;
      y = -y;
      z = -z;
    }
    // Keep invalid edges visible to the caller's conservative arithmetic gate.
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      const mask = this.slots.length - 1;
      let slot =
        (Math.imul(this.hash(x), 31) ^
          Math.imul(this.hash(y), 17) ^
          this.hash(z)) &
        mask;
      while (this.slots[slot]) {
        const index = (this.slots[slot] - 1) * 3;
        if (
          this.values[index] === x &&
          this.values[index + 1] === y &&
          this.values[index + 2] === z
        )
          return false;
        slot = (slot + 1) & mask;
      }
      this.slots[slot] = this.count + 1;
    }
    const index = this.count++ * 3;
    this.values[index] = x;
    this.values[index + 1] = y;
    this.values[index + 2] = z;
    return true;
  }
}

export function hullEdgeDirections(
  hull: CollisionHull,
  unit = false,
): SatDirections {
  const directions = new SatDirections(hull.edges.length);
  for (const [a, b] of hull.edges) {
    const start = hull.vertices[a],
      end = hull.vertices[b];
    let x = end.x - start.x,
      y = end.y - start.y,
      z = end.z - start.z;
    if (unit) {
      const squared = x * x + y * y + z * z;
      if (!(squared > 1e-12 && Number.isFinite(squared))) continue;
      const scale = 1 / Math.sqrt(squared);
      x *= scale;
      y *= scale;
      z *= scale;
    }
    directions.add(x, y, z);
  }
  return directions;
}

/** Caller-owned scalar projection storage avoids tuples on every SAT axis. */
export function projectHullAxis(
  hull: CollisionHull,
  x: number,
  y: number,
  z: number,
  result: Float64Array,
  offset: number,
): void {
  let low = Infinity,
    high = -Infinity;
  const count = hull.vertexOrder?.length ?? hull.vertices.length;
  for (let index = 0; index < count; index++) {
    const point = hull.vertices[hull.vertexOrder?.[index] ?? index];
    const value = point.x * x + point.y * y + point.z * z;
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  result[offset] = low;
  result[offset + 1] = high;
}
