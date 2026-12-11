import { Matrix4, Vector3 } from "three";
import {
  applyNativePedBoneMatrix,
  type NativePedInstance,
  type NativePedInstanceBone,
} from "./ped-native-instance";

interface Joint {
  side: -1 | 0 | 1;
  bones: NativePedInstanceBone[];
  moving: boolean;
}

// The pose contains flat matrices in the presentation group's coordinate
// system. A shoulder rotation has to move its entire authored chain together.
function joints(instance: NativePedInstance): Joint[] {
  const { template, poseBones, bones } = instance;
  const chains: Joint[] = [];
  const parents: (Joint | undefined)[] = [];
  for (let i = 1; i < bones.length; i++) {
    const pose = poseBones[i];
    let chain = parents[pose.parent];
    if (!chain && pose.childAttachment) {
      const arm =
        !template.form.nonHumanoid &&
        /\b([LR]) Arm1$/i.exec(template.bones[i].name);
      if (i === template.form.headBone || arm) {
        chain = {
          side: arm ? (arm[1].toUpperCase() === "L" ? -1 : 1) : 0,
          bones: [],
          moving: false,
        };
        chains.push(chain);
      }
    }
    parents[i] = chain;
    chain?.bones.push(bones[i]);
  }
  return chains;
}

const sampleMs = 100;
const pivot = new Vector3(),
  offset = new Vector3(),
  axis = new Vector3(),
  rotation = new Matrix4();

/** Cosmetic idle on a retained FORM. No BON, movement, random or PHIL visits.
 * The population index staggers both the sample times and the gestures. */
export class DistantPedMotion {
  private readonly joints: Joint[];
  private sample = -1;
  private weight = 0;
  constructor(private readonly instance: NativePedInstance) {
    this.joints = joints(instance);
  }

  update(timeMs: number, index: number, weight: number): void {
    const sample = Math.floor((timeMs + ((index * 37) % sampleMs)) / sampleMs);
    if (sample === this.sample && weight === this.weight) return;
    this.sample = sample;
    this.weight = weight;
    const phase = index * Math.PI * (3 - Math.sqrt(5));
    const t = sample * (sampleMs / 1000) * (0.85 + (index % 11) * 0.03);
    const gesture = Math.sin(t * 1.65 + phase);
    for (const joint of this.joints) {
      const { side, bones } = joint;
      // Alternate the shoulders. Each arm eases to rest for half a cycle.
      const angle = side
        ? -0.32 * Math.max(0, side * gesture) ** 2
        : 0.46 * Math.sin(t * 1.24 + phase) + 0.15 * Math.sin(t * 2.31 - phase);
      if (!angle && !joint.moving) continue;
      joint.moving = angle !== 0;
      const root = bones[0];
      applyNativePedBoneMatrix(root);
      pivot
        .fromArray(this.instance.poseBones[root.index].childAttachment!)
        .applyMatrix4(root.actor.matrix);
      const dir = this.instance.direction;
      if (side && Math.hypot(dir[0], dir[2]) > 1e-5)
        axis.set(dir[2], 0, -dir[0]).normalize();
      else axis.set(0, 1, 0);
      rotation.makeRotationAxis(axis, angle * weight);
      offset.copy(pivot).applyMatrix4(rotation);
      rotation.setPosition(offset.subVectors(pivot, offset));
      for (const bone of bones) {
        if (bone !== root) applyNativePedBoneMatrix(bone);
        bone.actor.matrix.premultiply(rotation);
        // The dormant root remains certified. Refresh only changed branches.
        bone.actor.updateMatrixWorld(true);
      }
    }
  }

  restore(): void {
    if (this.sample < 0) return;
    for (const joint of this.joints) {
      if (!joint.moving) continue;
      joint.moving = false;
      for (const bone of joint.bones) {
        applyNativePedBoneMatrix(bone);
        bone.actor.updateMatrixWorld(true);
      }
    }
    this.sample = -1;
  }
}
