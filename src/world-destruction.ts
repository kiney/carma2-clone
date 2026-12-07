import {
  Box3,
  BufferGeometry,
  Float32BufferAttribute,
  Material,
  Matrix3,
  Matrix4,
  Mesh,
  Object3D,
  Plane,
  Texture,
  Triangle,
  Vector2,
  Vector3,
} from "three";
import type { DatModel, MatMaterial } from "./formats";
import type { Surface } from "./world";
import type { NativeOrderedActor } from "./native-actor-order";
import {
  createNativeSmashEdgeState,
  NATIVE_SMASH_EDGE_SELECTORS,
  prepareNativeSmashEdge,
  restoreNativeSmashEdgeMasks,
  type NativeSmashEdgeState,
} from "./world-smash-edge-flags";
import {
  copyNativeTextureSampling,
  nativeRenderMaterialSource,
} from "./native-material-render";
import {
  resolveFollowupActorSpec,
  type FollowupFace,
  type FollowupQuery,
} from "./world-followup";
import type { WorldActivationContact } from "./world-activation";
import { createModelGeometry } from "./render-geometry";
import {
  captureNativeGhostQuad,
  type NativeGhostQuad,
  type NativeGhostTriangle,
} from "./ghost-frame";
import { NativeSmashQueue } from "./smash-queue";
import type { WamSmashQueueContext } from "./damage";
import {
  numericSmashTriggerEligible,
  removalSmashTriggered,
  selectSmashLevel,
  smashContactAllowed,
  SMASH_BODY_IMPULSE_GATE,
  SMASH_TEXTURE_IMPULSE_GATE,
} from "./world-smash";
import type {
  SmashActivation,
  SmashCollisionMode,
  SmashConnotations,
  SmashReplacementFire,
  WorldSmashSpec,
} from "./world-smash";

export interface WorldSmashContact {
  actor: Object3D;
  /** Triangle in current rendered/index-buffer order, matching WorldCollision. */
  faceIndex?: number;
  material?: Material | string;
  /** Native solved model-unit normal impulse, before friction/application. */
  normalImpulse: number;
  kind: "body" | "wheel";
  bodyActor?: Object3D;
  /** Source delayed activation snapshots raw model-unit physics velocity. */
  impacteeVelocity?: Vector3;
  /** Authored followup direction/strength retained separately from its magnitude. */
  effectForce?: Vector3;
  /** Native queue copies this already metric, F32 starting-step vector. */
  smashStartingVelocity?: Vector3;
  /** Direct effects use solved impulse; queued effects use first starting speed. */
  effectMagnitude?: number;
  /** Runtime decal/texture identity scopes its per-level award latch. */
  effectIdentity?: object;
  impacteeTransform?: Matrix4;
  /** Queued visual ACT stays live; its car/physics owner is retained separately. */
  readActorMatrix?: () => Matrix4;
  /** Source UV-ordered MODEL-space quad/normal retained before patch rewrite. */
  ghostQuad?: NativeGhostQuad;
  /** Queued native identity XOR sampled game time; direct events use force XOR. */
  shrapnelSeed?: number;
  point?: Vector3;
  timeMs?: number;
}
export interface DestructionModel {
  identity?: object;
  geometry: BufferGeometry;
  materials?: Material | Material[];
}
export type DestructionModelAsset = DatModel | DestructionModel | Mesh;
export interface NativeFollowupCollection {
  /** The already clipped/capped WorldCollision.collectFaces prefix, before filtering. */
  surfaces: readonly Surface[];
  actorObjects: ReadonlyMap<NativeOrderedActor, Object3D>;
}
export interface WorldDestructionAssets {
  /** Production uses the existing native world collector. Omitted only by standalone
   * renderer fixtures; never sort/filter its prefix before returning it. */
  collectNativeFollowupFaces?: (
    query: FollowupQuery,
    capacity: number,
  ) => NativeFollowupCollection;
  /** Return an owned geometry clone with its actual registered MODEL identity
   * and captured MAT slots. Same-identity rejection disposes the unused clone. */
  resolveReplacementModel?: (
    asset: DestructionModelAsset,
    inherited: Material,
  ) => DestructionModel;
  onReplacementFire?: (actor: Object3D, fire: SmashReplacementFire) => void;
  textures?: ReadonlyMap<string, Texture>;
  models?: ReadonlyMap<string, DestructionModelAsset>;
  materials?: ReadonlyMap<string, Material>;
  /** Preserve native MAT identity, shader state and resource ownership. */
  cloneMaterial?: (material: Material) => Material;
  /** Synchronous resolver; callers can preload requiredModels before play. */
  resolveModel?: (name: string) => DestructionModelAsset | undefined;
  random?: () => number;
  onChange?: (change: WorldDestructionChange) => void;
  onConnotations?: (
    data: SmashConnotations,
    contact: WorldSmashContact,
    /** Native world texturechange suppresses activations/followups and awards. */
    suppressActivationsAndAwards?: boolean,
  ) => void;
  /** Enqueue synchronously: native 0x4ed5d0 snapshots candidates/context now and
   * samples a separate authored delay for each actor. Caller owns due actions. */
  onActivation?: (
    activation: SmashActivation,
    contact: WorldActivationContact,
  ) => void;
}
export interface WorldDestructionChange {
  actor: Object3D;
  spec: WorldSmashSpec;
  mode: WorldSmashSpec["mode"];
  level?: number;
  affectedFaceIndices: number[];
  geometryChanged: boolean;
  /** Legacy name: requests the existing solver restart, even for unchanged
   * prepared texture tiles. Collision dirtiness is geometryChanged instead. */
  requiresRebuild: boolean;
  collisionMode?: SmashCollisionMode;
  connotations?: SmashConnotations;
  /** Native queue may repeat final-level effects for crossed unflagged levels. */
  connotationRepeats?: number;
  decal?: Mesh;
}
export interface WorldDestructionResult {
  changed: boolean;
  /** Native cap returned by removal or non-solid texture modes. */
  threshold?: number;
  changes: WorldDestructionChange[];
  diagnostics: string[];
}
interface Vertex {
  position: Vector3;
  normal: Vector3;
  uv: Vector2;
}
interface Face {
  vertices: [Vertex, Vertex, Vertex];
  material: Material;
  /** Raw MODEL face MAT, distinct from the renderer's resolved ACT inheritance. */
  rawMaterial: MatMaterial | null | undefined;
  originalMaterial: string;
  sourceFace: number;
  smoothing: number;
  flags: number;
  collisionMode: SmashCollisionMode;
  patch?: string;
}
interface MeshData {
  original: Face[];
  faces: Face[];
  geometry: BufferGeometry;
  patches: Map<string, Patch>;
}
interface Patch {
  level: number;
  material: Material;
  faces: Face[];
  decal?: Mesh;
  bounds: [number, number, number, number];
  edgeState: NativeSmashEdgeState<Face>;
}
const key = (name: string) =>
  name.replace(/\.(act|dat|mat|pix|tiff?)$/i, "").toLowerCase();
function lookup<T>(
  map: ReadonlyMap<string, T> | undefined,
  name: string,
): T | undefined {
  if (!map) return;
  const direct = map.get(key(name)) ?? map.get(name);
  if (direct) return direct;
  for (const [id, value] of map) if (key(id) === key(name)) return value;
}
function materials(mesh: Mesh): Material[] {
  return Array.isArray(mesh.material) ? mesh.material : [mesh.material];
}
function mapOf(material: Material): Texture | null {
  return (material as Material & { map?: Texture | null }).map ?? null;
}
function cloneVertex(v: Vertex): Vertex {
  return {
    position: v.position.clone(),
    normal: v.normal.clone(),
    uv: v.uv.clone(),
  };
}
function mix(a: Vertex, b: Vertex, t: number): Vertex {
  return {
    position: a.position.clone().lerp(b.position, t),
    normal: a.normal.clone().lerp(b.normal, t).normalize(),
    uv: a.uv.clone().lerp(b.uv, t),
  };
}
function facesOf(mesh: Mesh): Face[] {
  const geometry = mesh.geometry,
    position = geometry.getAttribute("position"),
    uv = geometry.getAttribute("uv"),
    normal = geometry.getAttribute("normal"),
    index = geometry.index;
  if (!position) return [];
  const used = materials(mesh),
    count = index?.count ?? position.count;
  const faces: Face[] = [];
  for (let i = 0; i + 2 < count; i += 3) {
    const slot =
      geometry.groups.find((g) => i >= g.start && i < g.start + g.count)
        ?.materialIndex ?? 0;
    const material = used[slot];
    if (!material) continue;
    const corners = [0, 1, 2].map((c) => {
      const j = index ? index.getX(i + c) : i + c;
      return {
        position: new Vector3().fromBufferAttribute(position, j),
        normal: normal
          ? new Vector3().fromBufferAttribute(normal, j)
          : new Vector3(),
        uv: uv ? new Vector2(uv.getX(j), uv.getY(j)) : new Vector2(),
      };
    }) as [Vertex, Vertex, Vertex];
    if (!normal) {
      const n = new Triangle(
        ...(corners.map((v) => v.position) as [Vector3, Vector3, Vector3]),
      ).getNormal(new Vector3());
      for (const v of corners) v.normal.copy(n);
    }
    const sourceVertex = index ? index.getX(i) : i;
    const flags =
      geometry.userData.sourceFaceFlags?.[i / 3] ??
      geometry.userData.sourceFaces?.[Math.floor(sourceVertex / 3)]?.flags ??
      0;
    const rawFaceIndex =
      geometry.userData.c2PreparedSourceKind === "runtime-mutation"
        ? i / 3
        : Math.floor(sourceVertex / 3);
    const rawTable = geometry.userData.c2RawFaceMaterials as
      | (MatMaterial | null | undefined)[]
      | undefined;
    const rawMaterial =
      rawTable?.[rawFaceIndex] === null
        ? null
        : (rawTable?.[rawFaceIndex] ?? material.userData.c2SourceMaterial);
    faces.push({
      vertices: corners,
      material,
      rawMaterial,
      originalMaterial: material.name,
      sourceFace: i / 3,
      smoothing: geometry.userData.sourceFaces?.[rawFaceIndex]?.smoothing ?? 0,
      flags,
      collisionMode: geometry.userData.worldSmashFaceModes?.[i / 3] ?? "solid",
    });
  }
  return faces;
}
function sameVertex(a: Vertex, b: Vertex): boolean {
  return a.position.equals(b.position) && a.uv.equals(b.uv);
}
/** 0x4f1660 pairs the longest edge, not an entire material's faces. */
function pairFor(faces: Face[], face: Face): [Face, Face] | undefined {
  const edge = [
    [0, 1],
    [0, 2],
    [1, 2],
  ].sort(
    (a, b) =>
      face.vertices[b[0]].position.distanceToSquared(
        face.vertices[b[1]].position,
      ) -
      face.vertices[a[0]].position.distanceToSquared(
        face.vertices[a[1]].position,
      ),
  )[0];
  const a = face.vertices[edge[0]],
    b = face.vertices[edge[1]];
  for (const other of faces) {
    if (
      other === face ||
      key(other.originalMaterial) !== key(face.originalMaterial)
    )
      continue;
    if (
      other.vertices.some((v) => sameVertex(v, a)) &&
      other.vertices.some((v) => sameVertex(v, b))
    )
      return [face, other];
  }
}
function transformedUv(vertex: Vertex, material: Material): Vector2 {
  const uv = vertex.uv.clone(),
    map = mapOf(material);
  if (map) {
    if (map.matrixAutoUpdate) map.updateMatrix();
    uv.applyMatrix3(map.matrix);
  }
  return uv;
}
function uvAt(face: Face, point: Vector3): Vector2 | undefined {
  const bary = new Triangle(
    ...(face.vertices.map((v) => v.position) as [Vector3, Vector3, Vector3]),
  ).getBarycoord(point, new Vector3());
  if (!bary) return;
  const out = new Vector2();
  for (let i = 0; i < 3; i++)
    out.addScaledVector(
      transformedUv(face.vertices[i], face.material),
      bary.getComponent(i),
    );
  return out;
}
function cut(
  polygon: Vertex[],
  axis: 0 | 1,
  boundary: number,
  greater: boolean,
): [Vertex[], Vertex[]] {
  const inside: Vertex[] = [],
    outside: Vertex[] = [];
  if (!polygon.length) return [inside, outside];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i],
      b = polygon[(i + 1) % polygon.length],
      av = a.uv.getComponent(axis) - boundary,
      bv = b.uv.getComponent(axis) - boundary;
    const ai = greater ? av >= 0 : av <= 0,
      bi = greater ? bv >= 0 : bv <= 0;
    (ai ? inside : outside).push(a);
    if (ai !== bi) {
      const v = mix(a, b, av / (av - bv));
      inside.push(v);
      outside.push(cloneVertex(v));
    }
  }
  return [inside, outside];
}
function triangulate(polygon: Vertex[], face: Face, patch?: string): Face[] {
  const out: Face[] = [];
  for (let i = 1; i + 1 < polygon.length; i++) {
    const vertices = [polygon[0], polygon[i], polygon[i + 1]].map(
      cloneVertex,
    ) as Face["vertices"];
    if (
      new Triangle(
        ...(vertices.map((v) => v.position) as [Vector3, Vector3, Vector3]),
      ).getArea() <= 1e-12
    )
      continue;
    out.push({ ...face, vertices, patch });
  }
  return out;
}
function clipTile(
  face: Face,
  bounds: Patch["bounds"],
  patch: string,
): { inside: Face[]; outside: Face[] } {
  let polygon = face.vertices.map((v) => ({
    ...cloneVertex(v),
    uv: transformedUv(v, face.material),
  }));
  const outside: Face[] = [];
  const cuts: [0 | 1, number, boolean][] = [
    [0, bounds[0], true],
    [1, bounds[1], true],
    [0, bounds[2], false],
    [1, bounds[3], false],
  ];
  for (const [axis, boundary, greater] of cuts) {
    const [keep, rest] = cut(polygon, axis, boundary, greater);
    outside.push(...triangulate(rest, face));
    polygon = keep;
  }
  // Outside pieces use the original material and therefore original UV space.
  const map = mapOf(face.material);
  if (map) {
    const inverse = map.matrix.clone().invert();
    for (const f of outside)
      for (const v of f.vertices) v.uv.applyMatrix3(inverse);
  }
  return { inside: triangulate(polygon, face, patch), outside };
}
/** Map source edge bits onto host clipping triangles. Created interior diagonals
 * are suppressed; a source edge bit never migrates to an unrelated tile edge. */
function refreshSourceEdgeFlags(data: MeshData): boolean {
  const edges = new Map<string, { face: Face; edge: number }[]>();
  const positionKey = (point: Vector3) =>
    point.toArray().map(Math.fround).join(",");
  const onSegment = (point: Vector3, a: Vector3, b: Vector3) => {
    const ab = b.clone().sub(a),
      length = ab.lengthSq();
    if (!length) return point.distanceToSquared(a) <= 1e-12;
    const t = point.clone().sub(a).dot(ab) / length;
    return (
      t >= -1e-7 &&
      t <= 1 + 1e-7 &&
      point.distanceToSquared(a.clone().addScaledVector(ab, t)) <=
        1e-12 * Math.max(1, length)
    );
  };
  const previous = data.faces.map((face) => face.flags);
  for (const face of data.faces) {
    const original = data.original[face.sourceFace];
    face.flags = (original?.flags ?? face.flags) & ~7;
    for (let edge = 0; edge < 3; edge++) {
      const a = face.vertices[edge].position,
        b = face.vertices[(edge + 1) % 3].position;
      if (original)
        for (let sourceEdge = 0; sourceEdge < 3; sourceEdge++) {
          if (!(original.flags & (1 << sourceEdge))) continue;
          const sa = original.vertices[sourceEdge].position,
            sb = original.vertices[(sourceEdge + 1) % 3].position;
          if (onSegment(a, sa, sb) && onSegment(b, sa, sb))
            face.flags |= 1 << edge;
        }
      const key = [positionKey(a), positionKey(b)].sort().join("|");
      const shared = edges.get(key) ?? [];
      for (const other of shared)
        if (
          other.face.sourceFace === face.sourceFace ||
          (face.patch !== undefined && face.patch === other.face.patch)
        ) {
          other.face.flags |= 1 << other.edge;
          face.flags |= 1 << edge;
        }
      shared.push({ face, edge });
      edges.set(key, shared);
    }
  }
  return data.faces.some((face, index) => face.flags !== previous[index]);
}
function publishSourceEdgeFlags(data: MeshData): void {
  data.geometry.userData.sourceFaceFlags = Uint8Array.from(
    data.faces.map((face) => face.flags),
  );
  // Both collision and live prepared-model sampling read this current MODEL.
  // Updating only the collision byte array leaves its prepared source stale
  // until the deferred texture tier eventually rewrites the geometry.
  if (data.geometry.userData.c2PreparedSourceKind === "runtime-mutation") {
    const sources = data.geometry.userData.sourceFaces as DatModel["faces"];
    data.faces.forEach((face, index) => {
      sources[index].flags = face.flags;
    });
  }
}
function writeFaces(mesh: Mesh, data: MeshData): void {
  refreshSourceEdgeFlags(data);
  const geometry = new BufferGeometry(),
    positions: number[] = [],
    normals: number[] = [],
    uvs: number[] = [],
    mats: Material[] = [];
  let runSlot = -1,
    runStart = 0;
  for (const [i, face] of data.faces.entries()) {
    let slot = mats.indexOf(face.material);
    if (slot < 0) {
      slot = mats.length;
      mats.push(face.material);
    }
    if (slot !== runSlot) {
      if (runSlot >= 0) geometry.addGroup(runStart, i * 3 - runStart, runSlot);
      runStart = i * 3;
      runSlot = slot;
    }
    for (const v of face.vertices) {
      positions.push(...v.position.toArray());
      normals.push(...v.normal.toArray());
      uvs.push(...v.uv.toArray());
    }
  }
  if (runSlot >= 0)
    geometry.addGroup(runStart, data.faces.length * 3 - runStart, runSlot);
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new Float32BufferAttribute(normals, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
  // This is a new host MODEL topology, not the old DAT load episode. Retain
  // its actual raw MAT bindings and current vertices for live smoke consumers.
  geometry.userData.c2PreparedSourceKind = "runtime-mutation";
  geometry.userData.modelFlags = data.geometry.userData.modelFlags ?? 0;
  if (data.geometry.userData.c2NativeModelIdentity)
    Object.defineProperty(geometry.userData, "c2NativeModelIdentity", {
      value: data.geometry.userData.c2NativeModelIdentity,
      configurable: true,
      writable: true,
    });
  geometry.userData.sourcePositions = geometry.getAttribute("position").array;
  geometry.userData.sourceUVs = geometry.getAttribute("uv").array;
  geometry.userData.sourceVertexIndices = Uint32Array.from(
    { length: positions.length / 3 },
    (_, index) => index,
  );
  geometry.userData.sourceFaces = data.faces.map((face, index) => ({
    indices: [index * 3, index * 3 + 1, index * 3 + 2],
    material: index + 1,
    flags: face.flags,
    smoothing: face.smoothing,
  }));
  geometry.userData.sourceFaceFlags = Uint8Array.from(
    data.faces.map((f) => f.flags),
  );
  geometry.userData.worldSmashFaceModes = data.faces.map(
    (f) => f.collisionMode,
  );
  geometry.userData.worldSmashSourceFaces = data.faces.map((f) => f.sourceFace);
  geometry.userData.c2RawFaceMaterials = data.faces.map(
    (face) => face.rawMaterial,
  );
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();
  mesh.geometry = geometry;
  mesh.material = mats;
  data.geometry = geometry;
  mesh.userData.worldSmashFaceModes = geometry.userData.worldSmashFaceModes;
}

/** Independent original world destruction. Geometry/material changes are private
 * to an actor or UV tile; callbacks let the owner rebuild collision before retry.
 * Source: HW dispatcher0x4f0ec0, tile creation0x4f1660, threshold queue0x4ee010.
 */
export class WorldDestruction {
  /** Changes consumed by the simulation's collision-cache flush barrier. */
  geometryRevision = 0;
  private collisionChanges = new Set<Object3D>();
  /** Single collision adapter consumer; preserve notifications independently
   * of physical mesh/topology/eligibility changes, including deferred commits. */
  drainCollisionChanges(): Object3D[] {
    const actors = [...this.collisionChanges];
    this.collisionChanges.clear();
    return actors;
  }
  readonly retainActors: Object3D[] = [];
  readonly requiredModels: string[];
  readonly diagnostics: string[] = [];
  private meshes = new WeakMap<Mesh, MeshData>();
  private actorSpecs = new WeakMap<Object3D, number[]>();
  private done = new WeakMap<Object3D, Set<number>>();
  private noChangeTime = new Map<number, number>();
  private modelCache = new Map<string, DestructionModelAsset>();
  private timeMs = 0;
  private bindings = new Map<string, number>();
  private ownedGeometry = new Set<BufferGeometry>();
  private ownedMaterials = new Set<Material>();
  private ownedTextures = new Set<Texture>();
  private damageTextures = new WeakMap<
    Texture,
    Map<string, { map: Texture; version: number }>
  >();
  private decals = new Set<Mesh>();
  private sharedSmashQueue?: NativeSmashQueue<WamSmashQueueContext>;
  private nextSmashIdentity = 1;
  private readonly smashIdentities = new WeakMap<object, number>();
  configureSmashQueue(queue?: NativeSmashQueue<WamSmashQueueContext>): void {
    this.sharedSmashQueue = queue;
  }
  constructor(
    public root: Object3D,
    readonly specs: readonly WorldSmashSpec[],
    readonly assets: WorldDestructionAssets = {},
  ) {
    // HW0x4f0940 re-encodes each material identifier; duplicates are overwritten
    // in source order. ReadSmashableEnvironment does the same for numeric NN.
    for (const [i, spec] of specs.entries())
      this.bindings.set(`${spec.trigger.kind}:${key(spec.trigger.name)}`, i);
    this.requiredModels = [
      ...new Set(
        specs.flatMap((s) => (s.replacement ? [s.replacement.model] : [])),
      ),
    ];
    const retained = new Set<Object3D>();
    root.traverse((object) => {
      const indices: number[] = [];
      let mutableMaterial = false;
      for (const [i, spec] of specs.entries()) {
        if (
          this.bindings.get(
            `${spec.trigger.kind}:${key(spec.trigger.name)}`,
          ) !== i
        )
          continue;
        if (spec.trigger.kind === "number") {
          if (
            /^&\d{2}/.test(object.name) &&
            Number(object.name.slice(1, 3)) === spec.trigger.index
          )
            indices.push(i);
        } else if (
          spec.trigger.kind === "model" &&
          key(object.name) === key(spec.trigger.name)
        )
          indices.push(i);
        else if (
          spec.trigger.kind === "material" &&
          object instanceof Mesh &&
          materials(object).some((m) => key(m.name) === key(spec.trigger.name))
        ) {
          // UV-tile texture changes/decal state are actor-local too. Batching
          // these models would separate original collision faces from the
          // visible geometry that the smash queue modifies.
          mutableMaterial = true;
          if (spec.mode === "remove" || spec.mode === "replacemodel")
            indices.push(i);
        }
      }
      if (!indices.length && !mutableMaterial) return;
      // A THREE mesh is the render model inside its ACT group. Retain the ACT
      // group so children, native identifiers and transforms remain available.
      const actor =
        object instanceof Mesh && object.parent && object.parent !== root
          ? object.parent
          : object;
      if (indices.length)
        this.actorSpecs.set(actor, [
          ...new Set([...(this.actorSpecs.get(actor) ?? []), ...indices]),
        ]);
      actor.userData.worldSmashOriginalIdentifier ??= actor.name;
      actor.userData.worldSmashRetained = true;
      actor.userData.worldSmashSpecIndices = this.actorSpecs.get(actor);
      retained.add(actor);
    });
    this.retainActors.push(
      ...[...retained].filter(
        (actor) =>
          ![...retained].some(
            (other) => other !== actor && this.isDescendant(actor, other),
          ),
      ),
    );
  }
  private isDescendant(object: Object3D, parent: Object3D): boolean {
    for (let node: Object3D | null = object.parent; node; node = node.parent)
      if (node === parent) return true;
    return false;
  }
  async preload(
    load: (name: string) => Promise<DestructionModelAsset | undefined>,
  ): Promise<void> {
    for (const name of this.requiredModels)
      if (!this.resolveModel(name)) {
        const model = await load(name);
        if (model) this.modelCache.set(key(name), model);
        else this.diagnostics.push(`Missing replacement model '${name}'`);
      }
  }
  hasMaterialTrigger(name: string): boolean {
    return this.bindings.has(`material:${key(name)}`);
  }
  private resolveModel(name: string): DestructionModelAsset | undefined {
    return (
      this.modelCache.get(key(name)) ??
      this.assets.resolveModel?.(name) ??
      lookup(this.assets.models, name)
    );
  }
  private meshData(mesh: Mesh): MeshData {
    let data = this.meshes.get(mesh);
    if (!data || data.geometry !== mesh.geometry) {
      const faces = facesOf(mesh);
      data = {
        original: faces,
        faces: faces.map((face) => ({ ...face })),
        geometry: mesh.geometry,
        patches: new Map(),
      };
      this.meshes.set(mesh, data);
    }
    return data;
  }
  private random(): number {
    const n = this.assets.random?.() ?? Math.random();
    if (!Number.isFinite(n) || n < 0 || n >= 1)
      throw new Error("World destruction random must be in [0,1)");
    return n;
  }
  private rewrite(mesh: Mesh, data: MeshData): void {
    const old = data.geometry;
    writeFaces(mesh, data);
    this.ownedGeometry.add(mesh.geometry);
    if (this.ownedGeometry.delete(old)) old.dispose();
  }
  dispose(): void {
    for (const decal of this.decals) decal.removeFromParent();
    for (const geometry of this.ownedGeometry) geometry.dispose();
    for (const material of this.ownedMaterials) material.dispose();
    for (const texture of this.ownedTextures) texture.dispose();
    this.ownedGeometry.clear();
    this.ownedMaterials.clear();
    this.ownedTextures.clear();
    this.damageTextures = new WeakMap();
    this.decals.clear();
  }
  /** Native predicted game time may regress after its stall correction.
   * Noncar deadlines belong to WorldActivationRuntime, not a monotonic guard. */
  update(timeMs: number): void {
    if (!Number.isFinite(timeMs) || timeMs < 0)
      throw new Error("Invalid destruction time");
    this.timeMs = timeMs;
  }
  private effects(
    data: SmashConnotations | undefined,
    contact: WorldSmashContact,
    out: WorldDestructionResult,
    suppressActivationsAndAwards = false,
  ): void {
    if (!data) return;
    this.assets.onConnotations?.(data, contact, suppressActivationsAndAwards);
    if (
      !suppressActivationsAndAwards &&
      data.activations.length &&
      !this.assets.onActivation &&
      !this.assets.onConnotations
    )
      out.diagnostics.push("Noncar activation requires onActivation callback");
    for (const activation of suppressActivationsAndAwards
      ? []
      : data.activations)
      this.assets.onActivation?.(activation, contact);
    this.update(Math.max(this.timeMs, contact.timeMs ?? this.timeMs));
  }
  private record(
    change: WorldDestructionChange,
    contact: WorldSmashContact,
    out: WorldDestructionResult,
    suppressActivationsAndAwards = false,
  ): void {
    out.changed = true;
    out.changes.push(change);
    if (change.geometryChanged) {
      this.geometryRevision++;
      this.collisionChanges.add(change.actor);
    }
    this.assets.onChange?.(change);
    for (let repeat = 0; repeat < (change.connotationRepeats ?? 1); repeat++)
      this.effects(
        change.connotations,
        contact,
        out,
        suppressActivationsAndAwards,
      );
  }
  private owner(
    contact: WorldSmashContact,
    specIndex: number,
  ): Object3D | undefined {
    for (let node: Object3D | null = contact.actor; node; node = node.parent)
      if (this.actorSpecs.get(node)?.includes(specIndex)) return node;
  }
  private contactMesh(contact: WorldSmashContact): Mesh | undefined {
    if (contact.actor instanceof Mesh) return contact.actor;
    return contact.actor.children.find((o) => o instanceof Mesh) as
      | Mesh
      | undefined;
  }
  private convertedModel(
    asset: DestructionModelAsset,
    inherited: Material,
  ): DestructionModel {
    if (this.assets.resolveReplacementModel)
      return this.assets.resolveReplacementModel(asset, inherited);
    if (asset instanceof Mesh)
      return { geometry: asset.geometry.clone(), materials: materials(asset) };
    if ("geometry" in asset)
      return {
        geometry: asset.geometry.clone(),
        materials: asset.materials ?? inherited,
      };
    const geometry = createModelGeometry(asset),
      slots = [...new Set(asset.faces.map((f) => f.material))];
    const used = slots.map((slot) =>
      slot === 0
        ? inherited
        : (lookup(this.assets.materials, asset.materials[slot - 1]) ??
          inherited),
    );
    return { geometry, materials: used };
  }
  /** Followup selection includes pass-through triangles; collision cells
   * deliberately omit them. The cap is applied before target eligibility. */
  collectFollowupFaces(
    query: FollowupQuery,
    capacity: number,
    options: {
      readActorPose?: (actor: Object3D) => Matrix4 | undefined;
      isRegisteredNoncar?: (actor: Object3D) => boolean;
    } = {},
  ): FollowupFace[] {
    const result: FollowupFace[] = [];
    if (this.assets.collectNativeFollowupFaces) {
      const collected = this.assets.collectNativeFollowupFaces(query, capacity);
      // Every collected face consumes capacity, even if no browser gameplay ACT
      // adapter exists. Missing adapters must not admit later native candidates.
      for (const surface of collected.surfaces.slice(0, capacity)) {
        const native = surface.native;
        if (!native)
          throw new Error(
            "Native followup collector omitted native face identity",
          );
        const actor = collected.actorObjects.get(native.actor);
        // MungeFaces allocates new native ACTs without authored Object3D wrappers.
        // Their native identity/name is distinct from the source render owner in
        // surface.actor/source; borrowing that owner's registration would admit
        // an unrelated ordinary target and merge pending material-face tasks.
        const indices = actor
          ? (this.actorSpecs.get(actor) ??
            actor.userData.worldSmashSpecIndices ??
            [])
          : [];
        const ordinarySpec = resolveFollowupActorSpec(this.specs, indices, [
          native.model.source?.name ?? "",
          surface.source?.modelName ?? "",
          actor?.userData.worldSmashOriginalIdentifier ??
            actor?.name ??
            native.actor.name,
        ]);
        const numberedSpec = indices
          .map((i: number) => this.specs[i])
          .filter((spec: WorldSmashSpec) => spec.trigger.kind === "number")
          .at(-1);
        const materialName =
          surface.source?.materialName ??
          native.material?.name ??
          surface.material;
        const materialIndex = this.bindings.get(
          `material:${key(materialName)}`,
        );
        const materialSpec =
          materialIndex === undefined ? undefined : this.specs[materialIndex];
        result.push({
          actor: {
            identity: actor ?? native.actor,
            readIdentifier: () => actor?.name ?? native.actor.name,
            // Source uses ACT local translation, even for inherited/reparented ACTs.
            readTranslation: () =>
              native.actor.matrix.slice(9, 12) as [number, number, number],
            ordinarySpec,
            ordinarySpecProxy: !!ordinarySpec,
            numbered: {
              registered: actor
                ? (options.isRegisteredNoncar?.(actor) ?? !!numberedSpec)
                : false,
              argument:
                numberedSpec?.trigger.kind === "number"
                  ? numberedSpec.trigger.argument
                  : 0,
            },
          },
          groupIndex: native.nativeGroup,
          faceIndex: native.nativeFace,
          vertices: [
            surface.a.toArray(),
            surface.b.toArray(),
            surface.c.toArray(),
          ],
          normal: surface.normal.toArray(),
          material: {
            identifier: native.material?.name ?? surface.material,
            spec: materialSpec,
            specProxy: !!materialSpec,
          },
          source: {
            actor: surface.actor,
            faceIndex: surface.faceIndex,
            material: materialName,
            native,
          },
        });
      }
      return result;
    }
    // Standalone/synthetic renderer fallback; production supplies the native owner.
    const box = new Box3(new Vector3(...query.min), new Vector3(...query.max));
    const trackInverse = new Matrix4()
      .fromArray([...query.trackMatrix])
      .invert();
    this.root.updateWorldMatrix(true, true);
    this.root.traverse((node) => {
      if (!(node instanceof Mesh) || result.length >= capacity) return;
      for (
        let ancestor: Object3D | null = node;
        ancestor;
        ancestor = ancestor.parent
      )
        if (ancestor.userData.worldSmashDisabled) return;
      const data = this.meshData(node);
      let actor: Object3D = node.parent ?? node;
      for (
        let ancestor: Object3D | null = node;
        ancestor;
        ancestor = ancestor.parent
      )
        if (
          this.actorSpecs.has(ancestor) ||
          options.isRegisteredNoncar?.(ancestor)
        ) {
          actor = ancestor;
          break;
        }
      const indices = this.actorSpecs.get(actor) ?? [];
      const ordinarySpec = resolveFollowupActorSpec(this.specs, indices, [
        node.name,
        actor.name,
        actor.userData.worldSmashOriginalIdentifier ?? actor.name,
      ]);
      const numberedSpec = indices
        .map((i) => this.specs[i])
        .filter((spec) => spec.trigger.kind === "number")
        .at(-1);
      const pose = options.readActorPose?.(actor);
      const meshMatrix = pose
        ? pose
            .clone()
            .multiply(actor.matrixWorld.clone().invert())
            .multiply(node.matrixWorld)
        : node.matrixWorld;
      for (const [index, face] of data.faces.entries()) {
        if (result.length >= capacity) break;
        const vertices = face.vertices.map((vertex) =>
          vertex.position.clone().applyMatrix4(meshMatrix),
        );
        const local = vertices.map((vertex) =>
          vertex.clone().applyMatrix4(trackInverse),
        );
        if (!box.intersectsTriangle(new Triangle(local[0], local[1], local[2])))
          continue;
        const materialIndex = this.bindings.get(
          `material:${key(face.originalMaterial)}`,
        );
        const materialSpec =
          materialIndex === undefined ? undefined : this.specs[materialIndex];
        const normal = new Triangle(
          vertices[0],
          vertices[1],
          vertices[2],
        ).getNormal(new Vector3());
        const groupIndex = Math.max(
          0,
          data.geometry.groups.findIndex(
            (group) =>
              index * 3 >= group.start && index * 3 < group.start + group.count,
          ),
        );
        result.push({
          actor: {
            identity: actor,
            readIdentifier: () => actor.name,
            readTranslation: () => {
              const current = options.readActorPose?.(actor);
              return current
                ? [
                    current.elements[12],
                    current.elements[13],
                    current.elements[14],
                  ]
                : actor.position.toArray();
            },
            ordinarySpec,
            ordinarySpecProxy: !!ordinarySpec,
            numbered: {
              registered: options.isRegisteredNoncar?.(actor) ?? !!numberedSpec,
              argument:
                numberedSpec?.trigger.kind === "number"
                  ? numberedSpec.trigger.argument
                  : 0,
            },
          },
          groupIndex,
          faceIndex: index,
          vertices: vertices.map((vertex) => vertex.toArray()) as [
            [number, number, number],
            [number, number, number],
            [number, number, number],
          ],
          normal: normal.toArray(),
          material: {
            identifier: face.originalMaterial,
            spec: materialSpec,
            specProxy: !!materialSpec,
          },
          source: {
            actor: node,
            faceIndex: index,
            material: face.originalMaterial,
          },
        });
      }
    });
    return result;
  }

  handleContact(contact: WorldSmashContact): WorldDestructionResult {
    return this.handleNativeContact(contact);
  }

  /** Installed delayed dispatcher enters SmashEnvironment/BashObject directly,
   * bypassing ProcessForcesCallback's .02 solved-contact gate. */
  handleFollowup(
    contact: WorldSmashContact,
    spec?: WorldSmashSpec,
    numbered = false,
  ): WorldDestructionResult {
    return this.handleNativeContact(contact, { spec, numbered });
  }

  private handleNativeContact(
    contact: WorldSmashContact,
    followup?: { spec?: WorldSmashSpec; numbered: boolean },
  ): WorldDestructionResult {
    const out: WorldDestructionResult = {
      changed: false,
      changes: [],
      diagnostics: [],
    };
    if (!Number.isFinite(contact.normalImpulse) || contact.normalImpulse < 0)
      throw new Error("Invalid smash normal impulse");
    if (
      contact.timeMs !== undefined &&
      (!Number.isFinite(contact.timeMs) || contact.timeMs < 0)
    )
      throw new Error("Invalid destruction contact time");
    if (contact.point && !contact.point.toArray().every(Number.isFinite))
      throw new Error("Invalid destruction contact point");
    if (
      !followup &&
      contact.kind === "body" &&
      !(contact.normalImpulse > SMASH_BODY_IMPULSE_GATE)
    )
      return out;
    const mesh = this.contactMesh(contact);
    const materialName =
      typeof contact.material === "string"
        ? contact.material
        : (contact.material?.name ??
          (mesh && contact.faceIndex !== undefined
            ? this.meshData(mesh).faces[contact.faceIndex]?.originalMaterial
            : undefined));
    for (const [i, spec] of this.specs.entries()) {
      if (followup?.numbered && spec.trigger.kind !== "number") continue;
      if (followup?.spec && spec !== followup.spec) continue;
      if (
        this.bindings.get(`${spec.trigger.kind}:${key(spec.trigger.name)}`) !==
        i
      )
        continue;
      const owner =
        spec.trigger.kind === "material" ? mesh : this.owner(contact, i);
      if (!owner || !owner.visible) continue;
      if (spec.trigger.kind === "material") {
        if (
          !materialName ||
          key(materialName) !== key(spec.trigger.name) ||
          !smashContactAllowed(spec.flags, contact.kind)
        )
          continue;
      }
      if (
        spec.trigger.kind === "model" &&
        !smashContactAllowed(spec.flags, contact.kind)
      )
        continue;
      if (
        spec.trigger.kind === "number" &&
        !(followup?.numbered
          ? (spec.trigger.argument & 2) !== 0
          : numericSmashTriggerEligible(spec.trigger, owner.name))
      )
        continue;
      if (spec.mode === "texturechange" || spec.mode === "decal") {
        if (spec.trigger.kind !== "material") {
          out.diagnostics.push(
            `Native actor-trigger ${spec.mode} has no handler for '${spec.trigger.name}'`,
          );
          continue;
        }
        if (
          !mesh ||
          contact.faceIndex === undefined ||
          contact.normalImpulse < SMASH_TEXTURE_IMPULSE_GATE
        )
          continue;
        this.texture(mesh, spec, i, contact, out);
        continue;
      }
      if (!removalSmashTriggered(spec, contact.normalImpulse, contact.kind))
        continue;
      if (spec.mode === "crush") {
        out.diagnostics.push(
          `Native world crush mode has no geometry handler for '${spec.trigger.name}'`,
        );
        continue;
      }
      if (spec.mode === "nochange") {
        const now = contact.timeMs ?? this.timeMs;
        if (this.noChangeTime.get(i) === now) continue;
        this.noChangeTime.set(i, now);
        const change: WorldDestructionChange = {
          actor: owner,
          spec,
          mode: spec.mode,
          affectedFaceIndices: [],
          geometryChanged: false,
          requiresRebuild: false,
          connotations: spec.connotations,
        };
        out.threshold ??= spec.removalThreshold;
        this.record(change, contact, out);
        continue;
      }
      if (spec.mode !== "replacemodel" && this.done.get(owner)?.has(i))
        continue;
      let change: WorldDestructionChange;
      if (spec.mode === "remove") {
        if (spec.trigger.kind === "material" && mesh) {
          const data = this.meshData(mesh);
          data.faces = data.faces.filter(
            (f) => key(f.originalMaterial) !== key(spec.trigger.name),
          );
          this.rewrite(mesh, data);
          if (!data.faces.length) mesh.visible = false;
        } else {
          owner.visible = false;
          owner.userData.worldSmashDisabled = true;
        }
        change = {
          actor: owner,
          spec,
          mode: spec.mode,
          affectedFaceIndices: [],
          geometryChanged: true,
          requiresRebuild: true,
          collisionMode: "passthrough",
          connotations: spec.connotations,
        };
      } else if (spec.mode === "replacemodel") {
        if (spec.trigger.kind === "material") {
          out.diagnostics.push(
            "Native material-trigger replacemodel has no replacement handler",
          );
          continue;
        }
        const replacement =
          spec.replacement && this.resolveModel(spec.replacement.model);
        if (!replacement || !mesh) {
          out.diagnostics.push(
            `Missing replacement model '${spec.replacement?.model ?? ""}'`,
          );
          continue;
        }
        const converted = this.convertedModel(replacement, materials(mesh)[0]);
        const identity =
          converted.identity ??
          (replacement instanceof Mesh
            ? replacement.geometry
            : "geometry" in replacement
              ? replacement.geometry
              : replacement);
        if (
          identity ===
          (mesh.geometry.userData.c2NativeModelIdentity ?? mesh.geometry)
        ) {
          converted.geometry.dispose();
          continue;
        }
        converted.geometry.userData.c2NativeModelIdentity = identity;
        if (this.ownedGeometry.delete(mesh.geometry)) mesh.geometry.dispose();
        mesh.geometry = converted.geometry;
        this.ownedGeometry.add(converted.geometry);
        mesh.material = converted.materials ?? materials(mesh)[0];
        mesh.name = spec.replacement!.model;
        if (owner !== mesh)
          for (const child of owner.children)
            if (child !== mesh) {
              // Installed SmashObject sets sibling ACT style NONE; ActorBoxPick
              // prunes that entire subtree. 0x4c8710 records the model-change
              // piping event, so the collider adapter needs its own prune flag.
              child.userData.worldSmashDisabled = true;
              child.visible = false;
            }
        this.meshes.delete(mesh);
        this.assets.onReplacementFire?.(owner, spec.replacement!.fire);
        change = {
          actor: owner,
          spec,
          mode: spec.mode,
          affectedFaceIndices: [],
          geometryChanged: true,
          requiresRebuild: true,
          connotations: spec.connotations,
        };
      } else continue;
      if (spec.mode !== "replacemodel") {
        let done = this.done.get(owner);
        if (!done) this.done.set(owner, (done = new Set()));
        done.add(i);
      }
      out.threshold ??= spec.removalThreshold;
      this.record(change, contact, out);
    }
    this.diagnostics.push(...out.diagnostics);
    if (this.diagnostics.length > 256)
      this.diagnostics.splice(0, this.diagnostics.length - 256);
    return out;
  }
  private texture(
    mesh: Mesh,
    spec: WorldSmashSpec,
    specIndex: number,
    contact: WorldSmashContact,
    out: WorldDestructionResult,
    traversal = {
      visited: new Set<string>(),
      state: { calls: 0 },
      selector: -1,
    },
  ): void {
    // Installed6a6920 bounds the entire source recursion episode to16 calls.
    if (traversal.state.calls++ >= 16) return;
    const data = this.meshData(mesh),
      currentFace = data.faces[contact.faceIndex!];
    if (!currentFace) {
      out.diagnostics.push(
        "Smash contact has stale face index; rebuild collision",
      );
      return;
    }
    const original = data.original[currentFace.sourceFace],
      pair = original && pairFor(data.original, original);
    if (!pair) {
      out.diagnostics.push(
        `Smash '${spec.trigger.name}' requires a longest-edge triangle partner`,
      );
      return;
    }
    const uv = pair.flatMap((f) =>
      f.vertices.map((v) => transformedUv(v, f.material)),
    );
    let bounds: Patch["bounds"] = [
      Math.min(...uv.map((v) => v.x)),
      Math.min(...uv.map((v) => v.y)),
      Math.max(...uv.map((v) => v.x)),
      Math.max(...uv.map((v) => v.y)),
    ];
    let requestedBounds: Patch["bounds"] | undefined;
    const sourceBounds = [...bounds] as Patch["bounds"];
    // Native first damaged level bit2 expands from one integer UV tile to quad.
    if (!(spec.levels[0]?.flags & 2)) {
      if (!contact.point) {
        out.diagnostics.push(
          "Local UV-tile smash requires a world contact point",
        );
        return;
      }
      mesh.updateWorldMatrix(true, false);
      const hit = uvAt(original, mesh.worldToLocal(contact.point.clone()));
      if (!hit) {
        out.diagnostics.push("Smash UV mapping is degenerate");
        return;
      }
      requestedBounds = [
        Math.floor(hit.x),
        Math.floor(hit.y),
        Math.ceil(hit.x),
        Math.ceil(hit.y),
      ];
      bounds = [
        Math.max(bounds[0], Math.floor(hit.x)),
        Math.max(bounds[1], Math.floor(hit.y)),
        Math.min(bounds[2], Math.ceil(hit.x)),
        Math.min(bounds[3], Math.ceil(hit.y)),
      ];
    }
    if (!(bounds[2] > bounds[0] && bounds[3] > bounds[1])) {
      out.diagnostics.push("Native smash UV tile has zero area");
      return;
    }
    const patchId = `${specIndex}:${pair
      .map((f) => f.sourceFace)
      .sort((a, b) => a - b)
      .join(",")}:${bounds.join(",")}`;
    if (traversal.visited.has(patchId)) return;
    traversal.visited.add(patchId);
    const old = data.patches.get(patchId);
    if (old && old.level >= spec.levels.length) return;
    const level = selectSmashLevel(
      spec,
      contact.normalImpulse,
      old?.level ?? 0,
    );
    // Missing local assets are a browser loading failure. Refuse preparation
    // before changing geometry; asset availability consumes no random draws.
    if (level > (old?.level ?? 0)) {
      const pixelmaps = spec.levels[level - 1].pixelmaps;
      if (!pixelmaps.length) {
        out.diagnostics.push("Smash level has no pixelmaps");
        return;
      }
      if (!pixelmaps.some((name) => lookup(this.assets.textures, name))) {
        out.diagnostics.push(`Missing smash pixelmap '${pixelmaps[0]}'`);
        return;
      }
    }
    const material =
      old?.material ??
      this.assets.cloneMaterial?.(original.material) ??
      original.material.clone();
    if (!old) {
      this.ownedMaterials.add(material);
      material.userData.worldSmashOriginalMaterial = original.originalMaterial;
      material.userData.worldSmashLevel = 0;
    }
    const selectedSources = new Set(pair.map((f) => f.sourceFace));
    let patch: Patch;
    if (old) {
      patch = old;
    } else {
      const inside: Face[] = [],
        outside: Face[] = [];
      for (const face of data.faces) {
        if (!selectedSources.has(face.sourceFace) || face.patch) {
          outside.push(face);
          continue;
        }
        const clipped = clipTile(face, bounds, patchId);
        inside.push(...clipped.inside);
        outside.push(...clipped.outside);
      }
      if (!inside.length) {
        out.diagnostics.push(
          "Smash UV tile does not intersect source geometry",
        );
        return;
      }
      for (const face of inside) {
        face.material = material;
        face.rawMaterial = material.userData.c2SourceMaterial;
        for (const v of face.vertices)
          v.uv.set(
            (v.uv.x - bounds[0]) / (bounds[2] - bounds[0]),
            (v.uv.y - bounds[1]) / (bounds[3] - bounds[1]),
          );
      }
      patch = {
        level: 0,
        material,
        faces: inside,
        bounds,
        edgeState: createNativeSmashEdgeState<Face>(),
      };
      if (spec.mode === "decal") {
        const overlay = new Mesh();
        overlay.name = `smash decal ${spec.trigger.name}`;
        const overlayData: MeshData = {
          original: inside,
          faces: inside,
          geometry: overlay.geometry,
          patches: new Map(),
        };
        this.rewrite(overlay, overlayData);
        overlay.userData.worldSmashDecal = true;
        overlay.userData.skipWorldCollision = true;
        overlay.renderOrder = mesh.renderOrder + 1;
        (
          material as Material & {
            polygonOffset?: boolean;
            polygonOffsetFactor?: number;
          }
        ).polygonOffset = true;
        (
          material as Material & { polygonOffsetFactor?: number }
        ).polygonOffsetFactor = -1;
        mesh.add(overlay);
        this.decals.add(overlay);
        patch.decal = overlay;
      } else data.faces = [...outside, ...inside];
    }
    data.patches.set(patchId, patch);
    if (spec.mode === "decal") {
      if (patch.decal) patch.decal.material = material;
    } else if (!old) this.rewrite(mesh, data);
    mesh.updateWorldMatrix(true, false);
    const ghostTriangle = (face: Face): NativeGhostTriangle => {
      const vertices = face.vertices.map((vertex) => ({
        position: vertex.position,
        uv: transformedUv(vertex, face.material),
      }));
      return [vertices[0], vertices[1], vertices[2]];
    };
    const captured: WorldSmashContact = {
      ...contact,
      point: contact.point?.clone(),
      impacteeVelocity: contact.impacteeVelocity?.clone(),
      smashStartingVelocity: contact.smashStartingVelocity?.clone(),
      effectMagnitude: Math.fround(
        contact.smashStartingVelocity?.length() ?? 0,
      ),
      effectIdentity: patch,
      impacteeTransform: contact.impacteeTransform?.clone(),
      effectForce: contact.effectForce?.clone(),
      ghostQuad: captureNativeGhostQuad(
        [ghostTriangle(pair[0]), ghostTriangle(pair[1])],
        bounds,
        // Native ModelPickBox applies the actor's upper 3x3 directly. The
        // face basis remains model-coordinate data, even for nonidentity ACTs.
        new Triangle(
          ...(original.vertices.map((v) => v.position) as [
            Vector3,
            Vector3,
            Vector3,
          ]),
        )
          .getNormal(new Vector3())
          .applyMatrix3(new Matrix3().setFromMatrix4(mesh.matrixWorld)),
      ),
    };
    // Native uses the runtime spec pointer. JS objects have no exposed address;
    // this stable scene identity preserves identity/time seeding without claiming
    // reproduction of Windows heap placement or its particular random episode.
    let smashIdentity = this.smashIdentities.get(patch);
    if (smashIdentity === undefined) {
      smashIdentity = this.nextSmashIdentity++;
      this.smashIdentities.set(patch, smashIdentity);
    }
    const deferred = !!this.sharedSmashQueue;
    const queue =
      this.sharedSmashQueue ?? new NativeSmashQueue<WamSmashQueueContext>();
    const status = queue.enqueue({
      key: patch,
      targetTier: level,
      getReachedTier: () => patch.level,
      getLevelCount: () => spec.levels.length + 1,
      hasModel: () => !!(patch.decal ?? mesh).geometry,
      context: {
        execute: (targetTier, reachedTier, timeMs) => {
          const result: WorldDestructionResult = deferred
            ? { changed: false, changes: [], diagnostics: [] }
            : out;
          this.commitTexture(
            mesh,
            data,
            patchId,
            patch,
            spec,
            targetTier,
            reachedTier,
            {
              ...captured,
              timeMs,
              shrapnelSeed: (smashIdentity! ^ timeMs) >>> 0,
            },
            result,
          );
          if (deferred) this.diagnostics.push(...result.diagnostics);
        },
      },
    });
    const authored = level > patch.level ? spec.levels[level - 1] : undefined;
    if (
      status !== "ignored" &&
      spec.mode !== "decal" &&
      (authored?.collisionMode === "passthrough" ||
        authored?.collisionMode === "edges")
    )
      out.threshold ??= authored.threshold;
    const acceptedEdges =
      status !== "ignored" && authored?.collisionMode === "edges";
    // Installed4f14c4..df passes !spec.field_2dc: original source specs retain
    // pointers; a later contact against its existing tile spec does not add them.
    const rememberSourceFaces = !old;
    let edgeChanged =
      acceptedEdges && restoreNativeSmashEdgeMasks(patch.edgeState);
    if (traversal.selector >= 0) {
      const selection = NATIVE_SMASH_EDGE_SELECTORS[traversal.selector];
      edgeChanged =
        prepareNativeSmashEdge(
          patch.edgeState,
          pair[selection.face],
          selection.mask,
          acceptedEdges,
          rememberSourceFaces,
        ) || edgeChanged;
    }
    if (edgeChanged) {
      refreshSourceEdgeFlags(data);
      publishSourceEdgeFlags(data);
    }
    // Geometry preparation is immediate even when the shared queue rejects
    // the request. No tier, map selection or connotation is committed here.
    if (this.sharedSmashQueue || status === "ignored")
      this.record(
        {
          actor: mesh,
          spec,
          mode: spec.mode,
          level: patch.level,
          affectedFaceIndices: data.faces.flatMap((f, i) =>
            f.patch === patchId ? [i] : [],
          ),
          geometryChanged: (!old || edgeChanged) && spec.mode !== "decal",
          requiresRebuild: spec.mode !== "decal",
          decal: patch.decal,
        },
        contact,
        out,
      );
    // Source recursion crosses only clipped unit-tile boundaries which extend
    // past the original paired quad. An ordinary neighbouring UV tile inside
    // that quad is independent. The probe is edge midpoint +.001*(edge-opposite).
    if (requestedBounds && spec.mode !== "decal") {
      const quad = captured.ghostQuad!.points;
      const edgeCorners = [
        [0, 2, 1, 3],
        [0, 1, 2, 3],
        [1, 3, 0, 2],
        [2, 3, 0, 1],
      ];
      for (let selector = 0; selector < 4; selector++) {
        if (selector === traversal.selector) continue;
        const overhang =
          selector < 2
            ? sourceBounds[selector] - requestedBounds[selector]
            : requestedBounds[selector] - sourceBounds[selector];
        if (overhang < 0.01) continue;
        const [a, b, c, d] = edgeCorners[selector];
        const midpoint = quad[a].clone().add(quad[b]).multiplyScalar(0.5);
        const opposite = quad[c].clone().add(quad[d]).multiplyScalar(0.5);
        const probe = midpoint
          .clone()
          .addScaledVector(midpoint.clone().sub(opposite), 0.001);
        const adjacent = data.original.find((face) => {
          if (pair.includes(face)) return false;
          const triangle = new Triangle(
            ...(face.vertices.map((vertex) => vertex.position) as [
              Vector3,
              Vector3,
              Vector3,
            ]),
          );
          const bary = triangle.getBarycoord(probe, new Vector3());
          return (
            bary &&
            Math.min(bary.x, bary.y, bary.z) >= -0.0001 &&
            Math.abs(triangle.getPlane(new Plane()).distanceToPoint(probe)) <
              0.5
          );
        });
        if (!adjacent) continue;
        const nextIndex = this.bindings.get(
          `material:${key(adjacent.originalMaterial)}`,
        );
        const nextSpec =
          nextIndex === undefined ? undefined : this.specs[nextIndex];
        if (!nextSpec || nextSpec.mode !== "texturechange") continue;
        const selection = NATIVE_SMASH_EDGE_SELECTORS[selector];
        const changed = prepareNativeSmashEdge(
          patch.edgeState,
          pair[selection.face],
          selection.mask,
          acceptedEdges,
          rememberSourceFaces,
        );
        if (changed) {
          refreshSourceEdgeFlags(data);
          publishSourceEdgeFlags(data);
          // This targeted publication invalidates this MODEL once; it does not
          // introduce another solver iteration or a global world rebuild.
          this.geometryRevision++;
          this.collisionChanges.add(mesh);
        }
        this.texture(
          mesh,
          nextSpec,
          nextIndex!,
          {
            ...contact,
            faceIndex: data.faces.findIndex(
              (face) => face.sourceFace === adjacent.sourceFace,
            ),
            point: probe.clone().applyMatrix4(mesh.matrixWorld),
          },
          out,
          { ...traversal, selector: (selector + 2) % 4 },
        );
      }
    }
    if (!this.sharedSmashQueue)
      queue.flush(
        () => Math.round(contact.timeMs ?? this.timeMs) >>> 0,
        (entry, timeMs) =>
          entry.context.execute(entry.targetTier, entry.reachedTier, timeMs),
      );
  }
  private damageTexture(source: Texture, material: Material): Texture {
    const flags = nativeRenderMaterialSource(material)
      ? (material.userData.c2NativeState?.flags ?? material.userData.c2Flags)
      : undefined;
    // Native materials override exactly these sampler bits. Other properties
    // remain inherited from the pixelmap. Tile transforms are baked into UVs,
    // so every cached damage map uses an identity matrix rather than the MAT's
    // original/FUNK matrix. Distinct runtimes own independent cache lifetimes.
    const sampling = [
      typeof flags === "number"
        ? (flags & 0x30000) | (flags & 0x10000 ? flags & 0x40000 : 0)
        : "source",
      source.mapping,
      source.channel,
      source.wrapS,
      source.wrapT,
      source.magFilter,
      source.minFilter,
      source.anisotropy,
      source.format,
      source.internalFormat,
      source.type,
      source.generateMipmaps,
      source.premultiplyAlpha,
      source.flipY,
      source.unpackAlignment,
      source.colorSpace,
    ].join(",");
    let variants = this.damageTextures.get(source);
    if (!variants) this.damageTextures.set(source, (variants = new Map()));
    const cached = variants.get(sampling);
    if (cached) {
      if (
        cached.version !== source.version ||
        cached.map.source !== source.source
      ) {
        cached.map.source = source.source;
        cached.map.needsUpdate = true;
        cached.version = source.version;
      }
      return cached.map;
    }
    const map = source.clone();
    map.matrixAutoUpdate = false;
    map.matrix.identity();
    copyNativeTextureSampling(map, material);
    variants.set(sampling, { map, version: source.version });
    this.ownedTextures.add(map);
    return map;
  }
  private commitTexture(
    mesh: Mesh,
    data: MeshData,
    patchId: string,
    patch: Patch,
    spec: WorldSmashSpec,
    level: number,
    reachedTier: number,
    contact: WorldSmashContact,
    out: WorldDestructionResult,
  ): void {
    const authored = spec.levels[level - 1];
    const name =
        authored.pixelmaps[
          Math.floor(this.random() * authored.pixelmaps.length)
        ],
      texture = lookup(this.assets.textures, name);
    if (!texture) {
      out.diagnostics.push(`Missing smash pixelmap '${name ?? ""}'`);
      return;
    }
    const map = this.damageTexture(texture, patch.material);
    const material = patch.material;
    const previousMap = (material as Material & { map?: Texture | null }).map;
    (material as Material & { map: Texture }).map = map;
    if (!previousMap) material.needsUpdate = true;
    material.userData.worldSmashLevel = level;
    patch.level = level;
    for (const face of patch.faces) {
      face.material = material;
      face.rawMaterial = material.userData.c2SourceMaterial;
      face.collisionMode = authored.collisionMode ?? "solid";
    }
    // The native flush resolves the actor's live model. An intervening model
    // replacement must not resurrect geometry captured during preparation.
    const liveGeometry =
      spec.mode !== "decal" && data.geometry === mesh.geometry;
    if (liveGeometry) {
      // Preparation already published the clipped topology and material slots.
      // A tier changes collision metadata and the material's map, not vertices
      // or native edge flags; retain the VBOs and prepared MODEL face order.
      const modes = data.geometry.userData.worldSmashFaceModes as string[];
      for (let index = 0; index < data.faces.length; index++)
        modes[index] = data.faces[index].collisionMode;
    }
    this.record(
      {
        actor: mesh,
        spec,
        mode: spec.mode,
        level,
        affectedFaceIndices: data.faces.flatMap((f, i) =>
          f.patch === patchId ? [i] : [],
        ),
        geometryChanged: liveGeometry,
        requiresRebuild: liveGeometry,
        collisionMode:
          spec.mode === "decal" ? undefined : authored.collisionMode,
        connotations: authored.connotations,
        connotationRepeats: spec.levels
          .slice(reachedTier, level)
          .filter((l) => !(l.flags & 1) || level - reachedTier === 1).length,
        decal: patch.decal,
      },
      contact,
      out,
      spec.mode !== "decal",
    );
  }
}
