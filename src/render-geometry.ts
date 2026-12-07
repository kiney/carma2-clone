import * as THREE from "three";
import type { DatFace, DatModel } from "./formats";

type SourceFace = Pick<DatFace, "indices" | "smoothing" | "flags" | "material">;

/** Recover live MODEL-space bounds from face-expanded render vertices while
 * retaining original vertices absent from every face. Those unused vertices
 * currently retain their original positions; crush does not yet mutate them. */
export function liveModelBounds(geometry: THREE.BufferGeometry): THREE.Box3 {
  const source = geometry.userData.sourcePositions as Float32Array | undefined;
  const mapping = geometry.userData.sourceVertexIndices as
    | Uint32Array
    | undefined;
  const rendered = geometry.getAttribute("position");
  const sourceLayout = geometry.userData.c2VertexLayout === "source";
  if (
    !source?.length ||
    source.length % 3 ||
    !rendered ||
    (sourceLayout
      ? rendered.count * 3 !== source.length
      : !mapping || mapping.length !== rendered.count)
  )
    throw new Error("Live MODEL bounds require original vertex metadata");
  const live = source.slice();
  const seen = new Set<number>();
  for (let i = 0; i < rendered.count; i++) {
    const index = sourceLayout ? i : mapping![i];
    if (index * 3 + 2 >= live.length)
      throw new Error("Live MODEL vertex mapping exceeds source bounds");
    if (seen.has(index)) continue;
    seen.add(index);
    live.set([rendered.getX(i), rendered.getY(i), rendered.getZ(i)], index * 3);
  }
  const bounds = new THREE.Box3();
  for (let i = 0; i < live.length; i += 3) {
    const point = new THREE.Vector3().fromArray(live, i);
    if (!point.toArray().every(Number.isFinite))
      throw new Error("Live MODEL vertex is nonfinite");
    bounds.expandByPoint(point);
  }
  return bounds;
}

/** Build render vertices per face corner so authored smoothing groups stay intact. */
export function createModelGeometry(model: DatModel): THREE.BufferGeometry {
  const faceCount = model.faces.length;
  const positions = new Float32Array(faceCount * 9);
  const uvs = new Float32Array(faceCount * 6);
  const sourceVertexIndices = new Uint32Array(faceCount * 3);
  const sourceFaces: SourceFace[] = model.faces.map((face) => ({
    indices: [...face.indices],
    smoothing: face.smoothing,
    flags: face.flags,
    material: face.material,
  }));
  const byMaterial = new Map<number, number[]>();

  for (let faceIndex = 0; faceIndex < faceCount; faceIndex++) {
    const face = model.faces[faceIndex];
    let indices = byMaterial.get(face.material);
    if (!indices) byMaterial.set(face.material, (indices = []));
    for (let corner = 0; corner < 3; corner++) {
      const sourceIndex = face.indices[corner];
      const renderIndex = faceIndex * 3 + corner;
      sourceVertexIndices[renderIndex] = sourceIndex;
      positions.set(
        model.positions.subarray(sourceIndex * 3, sourceIndex * 3 + 3),
        renderIndex * 3,
      );
      if (model.uvs.length >= sourceIndex * 2 + 2)
        uvs.set(
          model.uvs.subarray(sourceIndex * 2, sourceIndex * 2 + 2),
          renderIndex * 2,
        );
      indices.push(renderIndex);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute(
    "normal",
    new THREE.BufferAttribute(new Float32Array(positions.length), 3),
  );
  const orderedIndices: number[] = [];
  for (const indices of byMaterial.values()) {
    geometry.addGroup(
      orderedIndices.length,
      indices.length,
      geometry.groups.length,
    );
    orderedIndices.push(...indices);
  }
  geometry.setIndex(orderedIndices);
  geometry.userData.sourceVertexIndices = sourceVertexIndices;
  geometry.userData.sourcePositions = model.positions.slice();
  geometry.userData.sourceUVs = model.uvs.slice();
  geometry.userData.modelFlags = model.flags;
  geometry.userData.sourceFaces = sourceFaces;
  geometry.userData.c2Pivot = model.pivot ? [...model.pivot] : [0, 0, 0];
  updateModelNormals(geometry);
  // Most loaded meshes are static. Only retain per-mesh scratch once an
  // existing mesh actually undergoes a live normal recomputation.
  normalScratch.delete(geometry);
  geometry.computeBoundingSphere();
  return geometry;
}

interface NormalScratch {
  faceNormals: Float64Array;
  buckets: Int32Array;
  representatives: Int32Array;
  tails: Int32Array;
  next: Int32Array;
  groups: Int32Array;
  bits: Float32Array;
  words: Uint32Array;
}
const normalScratch = new WeakMap<THREE.BufferGeometry, NormalScratch>();

/** Recompute exact-XYZ BRender smoothing, including UV seams that separate or
 * join during deformation. Numeric buckets and face normals are reused rather
 * than allocating coordinate strings and a Vector3 for every face each tick. */
export function updateModelNormals(geometry: THREE.BufferGeometry): void {
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  const sourceVertexIndices = geometry.userData.sourceVertexIndices as
    | Uint32Array
    | undefined;
  const faces = geometry.userData.sourceFaces as SourceFace[] | undefined;
  if (!position || !normal || !sourceVertexIndices || !faces)
    throw new Error("Model geometry is missing source smoothing data");
  if (
    position.count !== faces.length * 3 ||
    sourceVertexIndices.length !== position.count
  )
    throw new Error(
      "Model geometry source smoothing data does not match vertices",
    );
  let scratch = normalScratch.get(geometry);
  if (!scratch || scratch.next.length !== position.count) {
    let capacity = 1;
    while (capacity < position.count * 2) capacity *= 2;
    const bits = new Float32Array(3);
    scratch = {
      faceNormals: new Float64Array(faces.length * 3),
      buckets: new Int32Array(capacity),
      representatives: new Int32Array(position.count),
      tails: new Int32Array(position.count),
      next: new Int32Array(position.count),
      groups: new Int32Array(position.count),
      bits,
      words: new Uint32Array(bits.buffer),
    };
    normalScratch.set(geometry, scratch);
  }
  const {
    faceNormals,
    buckets,
    representatives,
    tails,
    next,
    groups,
    bits,
    words,
  } = scratch;
  buckets.fill(-1);
  next.fill(-1);
  let groupCount = 0;
  for (let index = 0; index < position.count; index++) {
    const x = position.getX(index),
      y = position.getY(index),
      z = position.getZ(index);
    // Float32 bits select a bucket only; exact comparisons below retain the
    // original equality even for a Float64 position attribute or hash collision.
    bits[0] = x === 0 ? 0 : x;
    bits[1] = y === 0 ? 0 : y;
    bits[2] = z === 0 ? 0 : z;
    let hash =
      Math.imul(words[0], 73856093) ^
      Math.imul(words[1], 19349663) ^
      Math.imul(words[2], 83492791);
    hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
    let bucket = (hash ^ (hash >>> 16)) & (buckets.length - 1);
    while (buckets[bucket] !== -1) {
      const representative = representatives[buckets[bucket]];
      if (
        position.getX(representative) === x &&
        position.getY(representative) === y &&
        position.getZ(representative) === z
      )
        break;
      bucket = (bucket + 1) & (buckets.length - 1);
    }
    let group = buckets[bucket];
    if (group === -1) {
      group = groupCount++;
      buckets[bucket] = group;
      representatives[group] = index;
    } else next[tails[group]] = index;
    tails[group] = index;
    groups[index] = group;
  }
  for (let faceIndex = 0; faceIndex < faces.length; faceIndex++) {
    const first = faceIndex * 3;
    const ax = position.getX(first),
      ay = position.getY(first),
      az = position.getZ(first);
    const bx = position.getX(first + 1) - ax,
      by = position.getY(first + 1) - ay,
      bz = position.getZ(first + 1) - az;
    const cx = position.getX(first + 2) - ax,
      cy = position.getY(first + 2) - ay,
      cz = position.getZ(first + 2) - az;
    const nx = by * cz - bz * cy,
      ny = bz * cx - bx * cz,
      nz = bx * cy - by * cx;
    const inverseLength = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    faceNormals[first] = nx * inverseLength;
    faceNormals[first + 1] = ny * inverseLength;
    faceNormals[first + 2] = nz * inverseLength;
  }
  for (let index = 0; index < position.count; index++) {
    const faceIndex = Math.floor(index / 3);
    const smoothing = faces[faceIndex].smoothing;
    const mask = smoothing === 0 ? 0xffff : smoothing & 0xffff;
    let x = 0,
      y = 0,
      z = 0;
    for (
      let corner = representatives[groups[index]];
      corner !== -1;
      corner = next[corner]
    ) {
      const neighbor = Math.floor(corner / 3);
      const neighborSmoothing = faces[neighbor].smoothing;
      if (
        neighbor === faceIndex ||
        (mask &
          (neighborSmoothing === 0 ? 0xffff : neighborSmoothing & 0xffff)) !==
          0
      ) {
        x += faceNormals[neighbor * 3];
        y += faceNormals[neighbor * 3 + 1];
        z += faceNormals[neighbor * 3 + 2];
      }
    }
    const inverseLength = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    normal.setXYZ(
      index,
      x * inverseLength,
      y * inverseLength,
      z * inverseLength,
    );
  }
  normal.needsUpdate = true;
}
