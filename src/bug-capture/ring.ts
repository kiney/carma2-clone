export const DEFAULT_CAPTURE_MAX_AGE_MS = 180_000;
export const DEFAULT_CAPTURE_MAX_BYTES = 512 * 1024 * 1024;
export const DEFAULT_CAPTURE_MAX_RECORDS = 262_144;
export const CAPTURE_RECORD_OVERHEAD_BYTES = 128;
export const CAPTURE_SLOT_OVERHEAD_BYTES = 8;
export const DEFAULT_CAPTURE_RESERVE_BYTES = 64 * 1024;
export const DEFAULT_CAPTURE_SLAB_BYTES = 1024 * 1024;

export interface CaptureRecord {
  readonly timeMs: number;
  readonly kind: number;
  /** Owned, exact-size storage. Consumers must not mutate this payload. */
  readonly payload: Uint8Array<ArrayBuffer>;
}

export interface CaptureRingOptions {
  maxBytes?: number;
  maxAgeMs?: number;
  maxRecords?: number;
  reserveBytes?: number;
}

export interface CaptureRingStats {
  count: number;
  payloadBytes: number;
  accountedBytes: number;
  maxBytes: number;
  maxAgeMs: number;
  maxRecords: number;
  oldestTimeMs: number | null;
  newestTimeMs: number | null;
  droppedOversize: number;
  droppedInvalid: number;
  evictedAge: number;
  evictedBytes: number;
  evictedCapacity: number;
}

export interface CaptureSnapshot {
  readonly records: readonly CaptureRecord[];
  readonly stats: CaptureRingStats;
}

interface CaptureSlab {
  readonly id: number;
  readonly buffer: Uint8Array<ArrayBuffer>;
  used: number;
  refCount: number;
}

const EMPTY_PAYLOAD = new Uint8Array(0);
const MAX_POOLED_SLABS = 2;

function integer(value: number, name: string, minimum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(`${name} must be an integer >= ${minimum}`);
  }
  return value;
}

/**
 * O(1) removal with fixed typed-array metadata and pooled byte slabs; pushes
 * avoid per-record Uint8Array and JS wrapper object allocations in Old Space.
 * The budget charges payload bytes plus conservative bookkeeping estimates.
 * Snapshots return isolated exact-size copies; exportSnapshot() exposes
 * synchronous read-only views into active slabs for immediate Blob creation.
 */
export class BoundedCaptureRing {
  readonly maxBytes: number;
  readonly maxAgeMs: number;
  readonly maxRecords: number;
  private readonly baseBytes: number;
  private readonly slabSize: number;
  private readonly times: Float64Array;
  private readonly kinds: Uint32Array;
  private readonly slabIds: Int32Array;
  private readonly offsets: Uint32Array;
  private readonly lengths: Uint32Array;
  private readonly slabs = new Map<number, CaptureSlab>();
  private readonly freeSlabs: Uint8Array<ArrayBuffer>[] = [];
  private activeSlab: CaptureSlab | null = null;
  private nextSlabId = 1;
  private head = 0;
  private count = 0;
  private sequence = 0;
  private payloadBytes = 0;
  private logicalTimeMs = -Infinity;
  private droppedOversize = 0;
  private droppedInvalid = 0;
  private evictedAge = 0;
  private evictedBytes = 0;
  private evictedCapacity = 0;

  constructor(options: CaptureRingOptions = {}) {
    this.maxBytes = integer(
      options.maxBytes ?? DEFAULT_CAPTURE_MAX_BYTES,
      "maxBytes",
      1,
    );
    this.maxAgeMs = options.maxAgeMs ?? DEFAULT_CAPTURE_MAX_AGE_MS;
    if (!Number.isFinite(this.maxAgeMs) || this.maxAgeMs < 0) {
      throw new RangeError("maxAgeMs must be finite and nonnegative");
    }
    const reserve = integer(
      options.reserveBytes ?? DEFAULT_CAPTURE_RESERVE_BYTES,
      "reserveBytes",
      0,
    );
    const requested = integer(
      options.maxRecords ?? DEFAULT_CAPTURE_MAX_RECORDS,
      "maxRecords",
      1,
    );
    // Slots themselves consume budget even when the ring is empty.
    this.maxRecords = Math.min(
      requested,
      Math.floor(
        (this.maxBytes - reserve) /
          (CAPTURE_SLOT_OVERHEAD_BYTES + CAPTURE_RECORD_OVERHEAD_BYTES),
      ),
    );
    if (this.maxRecords < 1)
      throw new RangeError(
        "capture budget cannot hold the reserve and one record",
      );
    this.baseBytes = reserve + this.maxRecords * CAPTURE_SLOT_OVERHEAD_BYTES;
    const maxPayloadBudget = Math.max(
      1,
      this.maxBytes - this.baseBytes - CAPTURE_RECORD_OVERHEAD_BYTES,
    );
    this.slabSize = Math.min(
      DEFAULT_CAPTURE_SLAB_BYTES,
      Math.max(256, maxPayloadBudget),
    );
    this.times = new Float64Array(this.maxRecords);
    this.kinds = new Uint32Array(this.maxRecords);
    this.slabIds = new Int32Array(this.maxRecords);
    this.slabIds.fill(-1);
    this.offsets = new Uint32Array(this.maxRecords);
    this.lengths = new Uint32Array(this.maxRecords);
  }

  /** Monotonic push sequence; oldestSequence <= seq < nextSequence are live. */
  get nextSequence(): number {
    return this.sequence;
  }

  get oldestSequence(): number {
    return this.sequence - this.count;
  }

  /** Backward timestamps clamp to the latest observed finite timestamp. */
  advance(timeMs: number): void {
    if (!Number.isFinite(timeMs)) return;
    this.logicalTimeMs = Math.max(this.logicalTimeMs, timeMs);
    const cutoff = this.logicalTimeMs - this.maxAgeMs;
    while (this.count && this.times[this.head] < cutoff) {
      this.removeOldest();
      this.evictedAge = Math.min(Number.MAX_SAFE_INTEGER, this.evictedAge + 1);
    }
  }

  push(timeMs: number, kind: number, payload: Uint8Array): boolean {
    if (!(payload instanceof Uint8Array)) {
      this.droppedInvalid = Math.min(
        Number.MAX_SAFE_INTEGER,
        this.droppedInvalid + 1,
      );
      return false;
    }
    return this.pushSlice(timeMs, kind, payload, 0, payload.byteLength);
  }

  pushSlice(
    timeMs: number,
    kind: number,
    source: Uint8Array,
    byteOffset: number,
    byteLength: number,
  ): boolean {
    if (
      !Number.isFinite(timeMs) ||
      !Number.isInteger(kind) ||
      kind < 0 ||
      kind > 0xffffffff ||
      !(source instanceof Uint8Array) ||
      !Number.isInteger(byteOffset) ||
      !Number.isInteger(byteLength) ||
      byteOffset < 0 ||
      byteLength < 0 ||
      byteOffset + byteLength > source.byteLength
    ) {
      this.droppedInvalid = Math.min(
        Number.MAX_SAFE_INTEGER,
        this.droppedInvalid + 1,
      );
      return false;
    }
    this.advance(timeMs);
    // Preflight before copying: a tiny view cannot retain a huge input buffer,
    // and an oversized input cannot cause a transient huge allocation.
    const bytes = byteLength;
    if (
      bytes + this.baseBytes + CAPTURE_RECORD_OVERHEAD_BYTES >
      this.maxBytes
    ) {
      this.droppedOversize = Math.min(
        Number.MAX_SAFE_INTEGER,
        this.droppedOversize + 1,
      );
      return false;
    }
    if (this.count === this.maxRecords) {
      this.removeOldest();
      this.evictedCapacity = Math.min(
        Number.MAX_SAFE_INTEGER,
        this.evictedCapacity + 1,
      );
    }
    while (
      this.baseBytes +
        this.payloadBytes +
        (this.count + 1) * CAPTURE_RECORD_OVERHEAD_BYTES +
        bytes >
      this.maxBytes
    ) {
      this.removeOldest();
      this.evictedBytes = Math.min(
        Number.MAX_SAFE_INTEGER,
        this.evictedBytes + 1,
      );
    }
    const slot = (this.head + this.count) % this.maxRecords;
    this.times[slot] = this.logicalTimeMs;
    this.kinds[slot] = kind;
    this.lengths[slot] = bytes;
    if (bytes === 0) {
      this.slabIds[slot] = -1;
      this.offsets[slot] = 0;
    } else {
      const slab = this.acquireSlab(bytes);
      const offset = slab.used;
      if (byteOffset === 0 && bytes === source.byteLength) {
        slab.buffer.set(source, offset);
      } else {
        slab.buffer.set(
          source.subarray(byteOffset, byteOffset + bytes),
          offset,
        );
      }
      slab.used = offset + bytes;
      slab.refCount++;
      this.slabIds[slot] = slab.id;
      this.offsets[slot] = offset;
    }
    this.count++;
    this.sequence++;
    this.payloadBytes += bytes;
    return true;
  }

  private acquireSlab(bytes: number): CaptureSlab {
    if (
      this.activeSlab &&
      this.activeSlab.used + bytes <= this.activeSlab.buffer.byteLength
    ) {
      return this.activeSlab;
    }
    if (bytes > this.slabSize) {
      const slab: CaptureSlab = {
        id: this.nextSlabId++,
        buffer: new Uint8Array(bytes),
        used: 0,
        refCount: 0,
      };
      this.slabs.set(slab.id, slab);
      return slab;
    }
    const buffer = this.freeSlabs.pop() ?? new Uint8Array(this.slabSize);
    const slab: CaptureSlab = {
      id: this.nextSlabId++,
      buffer,
      used: 0,
      refCount: 0,
    };
    this.slabs.set(slab.id, slab);
    this.activeSlab = slab;
    return slab;
  }

  private removeOldest(): void {
    const slot = this.head;
    const length = this.lengths[slot];
    const slabId = this.slabIds[slot];
    this.payloadBytes -= length;
    this.slabIds[slot] = -1;
    this.offsets[slot] = 0;
    this.lengths[slot] = 0;
    this.head = (slot + 1) % this.maxRecords;
    this.count--;
    if (slabId !== -1) {
      const slab = this.slabs.get(slabId);
      if (slab && --slab.refCount === 0) {
        if (this.count === 0) {
          this.slabs.clear();
          this.activeSlab = null;
          this.freeSlabs.length = 0;
        } else if (slab === this.activeSlab) {
          slab.used = 0;
        } else {
          this.slabs.delete(slabId);
          if (
            slab.buffer.byteLength === this.slabSize &&
            this.freeSlabs.length < MAX_POOLED_SLABS
          ) {
            this.freeSlabs.push(slab.buffer);
          }
        }
      }
    } else if (this.count === 0) {
      this.slabs.clear();
      this.activeSlab = null;
      this.freeSlabs.length = 0;
    }
  }

  get stats(): CaptureRingStats {
    return {
      count: this.count,
      payloadBytes: this.payloadBytes,
      accountedBytes:
        this.baseBytes +
        this.payloadBytes +
        this.count * CAPTURE_RECORD_OVERHEAD_BYTES,
      maxBytes: this.maxBytes,
      maxAgeMs: this.maxAgeMs,
      maxRecords: this.maxRecords,
      oldestTimeMs: this.count ? this.times[this.head] : null,
      newestTimeMs: this.count
        ? this.times[(this.head + this.count - 1) % this.maxRecords]
        : null,
      droppedOversize: this.droppedOversize,
      droppedInvalid: this.droppedInvalid,
      evictedAge: this.evictedAge,
      evictedBytes: this.evictedBytes,
      evictedCapacity: this.evictedCapacity,
    };
  }

  /** Diagnostic inspection view preserving slot-array compatibility without
   * allocating per-slot objects on the hot push/evict path. */
  private get slots(): (CaptureRecord | undefined)[] {
    const view = new Array<CaptureRecord | undefined>(this.maxRecords).fill(
      undefined,
    );
    for (let i = 0; i < this.count; i++) {
      const slot = (this.head + i) % this.maxRecords;
      view[slot] = this.copySlot(slot);
    }
    return view;
  }

  private copySlot(slot: number): CaptureRecord {
    const length = this.lengths[slot];
    const owned = new Uint8Array(length);
    if (length > 0) {
      const slab = this.slabs.get(this.slabIds[slot])!;
      const offset = this.offsets[slot];
      owned.set(slab.buffer.subarray(offset, offset + length));
    }
    return {
      timeMs: this.times[slot],
      kind: this.kinds[slot],
      payload: owned,
    };
  }

  /** Stable under subsequent pushes/eviction; returns isolated exact-size copies. */
  snapshot(): CaptureSnapshot {
    const records = new Array<CaptureRecord>(this.count);
    for (let i = 0; i < this.count; i++) {
      records[i] = this.copySlot((this.head + i) % this.maxRecords);
    }
    return { records, stats: this.stats };
  }

  /** Zero-copy slab views valid ONLY for synchronous consumption (such as
   * immediate Blob construction before any further push/advance). */
  exportSnapshot(): CaptureSnapshot {
    const records = new Array<CaptureRecord>(this.count);
    for (let i = 0; i < this.count; i++) {
      const slot = (this.head + i) % this.maxRecords;
      const length = this.lengths[slot];
      let payload: Uint8Array<ArrayBuffer>;
      if (length === 0) {
        payload = EMPTY_PAYLOAD;
      } else {
        const slab = this.slabs.get(this.slabIds[slot])!;
        const offset = this.offsets[slot];
        payload = slab.buffer.subarray(offset, offset + length);
      }
      records[i] = {
        timeMs: this.times[slot],
        kind: this.kinds[slot],
        payload,
      };
    }
    return { records, stats: this.stats };
  }
}
