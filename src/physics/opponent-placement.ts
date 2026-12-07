import { Matrix4, Quaternion, Vector3 } from "three";
import type { TrackPathSection } from "../config";
import type { WorldCollision } from "../world";
import { nativeActorLookUp } from "../ai/actor-look";
import { findNearestPathSection } from "../ai/path-geometry";
import type { NativePathView } from "../ai/path-view";
import {
  NativeRematerializationState,
  type NativeActorPose,
} from "../ai/rematerialization-state";
import type { SimulatedCar, VehicleSimulation } from "./simulation";

const f = Math.fround;
const stored = (v: Vector3) => new Vector3(f(v.x), f(v.y), f(v.z));

/** Installed OnThisSection4a7d8f–4a7ec9 projects onto the current section,
 * stores the parameter before clamping and points the actor toward its end.
 */
export function nativeRematerializationSectionPose(
  position: Vector3,
  start: Vector3,
  finish: Vector3,
) {
  const a = stored(start),
    b = stored(finish),
    p = stored(position);
  if (![a, b, p].every((v) => v.toArray().every(Number.isFinite)))
    throw new Error("Invalid opponent rematerialization section geometry");
  const delta = stored(b.clone().sub(a));
  const square = delta.lengthSq();
  if (!square) return undefined;
  const t = f(
    ((p.x - a.x) * delta.x + (p.y - a.y) * delta.y + (p.z - a.z) * delta.z) /
      square,
  );
  const projected = stored(
    a.clone().addScaledVector(delta, Math.max(0, Math.min(1, t))),
  );
  const look = nativeActorLookUp(delta, projected);
  return { position: projected, orientation: look.quaternion };
}

/** Engine binding of the independently reconstructed native placement loop.
 * Real collision activity changes accompany every attempt and exhausted fallback.
 */
export class NativeOpponentPlacement {
  constructor(
    private readonly simulation: VehicleSimulation,
    private readonly world: WorldCollision,
    private readonly nodes: readonly Vector3[],
    private readonly sections: readonly TrackPathSection[],
    private readonly onFallback: (car: SimulatedCar) => void = () => {},
  ) {}

  onSection(
    car: SimulatedCar,
    view: NativePathView,
    slot: number,
    speed: number,
  ): 0 | 1 {
    if (this.simulation.isCarPhysicsActive(car)) return 1;
    if (!this.simulation.canActivateCarPhysics(car)) return this.defer(car);
    const entry = view.route[slot];
    const section = entry && view.sections[entry.section];
    if (!section) throw new Error("Missing opponent rematerialization section");
    const pose = nativeRematerializationSectionPose(
      car.state.position,
      view.nodes[section.nodeIndices[1 - entry.direction]],
      view.nodes[section.nodeIndices[entry.direction]],
    );
    return this.run(car, speed, pose);
  }

  nearest(car: SimulatedCar, speed: number): 0 | 1 {
    if (this.simulation.isCarPhysicsActive(car)) return 1;
    if (!this.simulation.canActivateCarPhysics(car)) return this.defer(car);
    const nearest = findNearestPathSection(
      car.state.position,
      this.nodes,
      this.sections,
    );
    if (!nearest)
      throw new Error("Cannot rematerialize opponent without a road");
    const pose = {
      position: nearest.intersection,
      orientation: nativeActorLookUp(nearest.direction, nearest.intersection)
        .quaternion,
    };
    const finish = this.nodes[this.sections[nearest.section].nodeIndices[1]];
    const distance = stored(finish.clone().sub(pose.position)).length();
    if (this.run(car, speed, pose) === 0) return 0;
    // Installed nearest wrapper4a7fe4–4a8056 supplies native near-end forces.
    car.state.accForce = car.state.brakeForce = 0;
    if (distance < 5) car.state.brakeForce = f(15 * car.properties.mass);
    else car.state.accForce = f(0.5 * car.properties.mass);
    return 1;
  }

  private defer(car: SimulatedCar): 0 {
    car.group.visible = false;
    car.state.accForce = car.state.brakeForce = car.state.curvature = 0;
    car.input.throttle = car.input.brake = car.input.steer = 0;
    car.input.handbrake = false;
    return 0;
  }

  private run(
    car: SimulatedCar,
    speed: number,
    projected: Pick<
      SimulatedCar["state"],
      "position" | "orientation"
    > = car.state,
  ): 0 | 1 {
    // Capacity refusal is separate from native placement exhaustion. No native
    // reset, ray, retry or fallback is consumed until the hierarchy can fit.
    if (!this.simulation.setCarPhysicsActive(car, true)) return this.defer(car);
    const pose = this.pose(projected);
    const actor = { pose, physical: false, renderStyle: 1, collisionFlags: 0 };
    const applyPose = (next: NativeActorPose, velocity: Vector3) => {
      const orientation = new Quaternion().setFromRotationMatrix(
        new Matrix4().makeBasis(next.row0, next.row1, next.row2),
      );
      this.simulation.rematerializePose(
        car,
        next.position,
        orientation,
        velocity,
      );
    };
    const runtime = new NativeRematerializationState(actor, {
      stableGroundRay: true,
      ray: (origin, direction) => {
        // The ground helper already performs wrapper41e380's metric-to-model
        // Float32 stores. Its callback consumes model coordinates directly.
        const length = direction.length();
        const hit = this.world.raycast(origin, direction, length);
        return {
          fraction: hit ? f(hit.distance / length) : 100,
          normal: hit?.normal ?? new Vector3(0, 1, 0),
        };
      },
      applyAttemptReset: applyPose,
      sensiblePlace: () => this.simulation.testCarPlacement(car),
      successResetSpecialVolume: () => {
        this.simulation.resetCarSpecialVolume(car);
      },
      pipe: () => {}, // Replay serialization is a separate unsupported subsystem.
      rebuild: () => {
        if (!actor.physical) this.simulation.setCarPhysicsActive(car, false);
        car.group.visible = actor.renderStyle !== 1;
      },
      clearDynamics: () => {
        car.state.velocity.set(0, 0, 0);
        car.state.angularVelocity.set(0, 0, 0);
        car.state.accForce = car.state.brakeForce = car.state.curvature = 0;
      },
      fallback: () => {
        // Exhaustion restores ACT, not the per-attempt caches. Teleport uses
        // the last aligned cached direction (HW4a8fd3–4a8fd9); replaying the
        // reset here would substitute the saved, possibly rolled orientation.
        car.state.position.copy(actor.pose.position);
        car.state.orientation.setFromRotationMatrix(
          new Matrix4().makeBasis(
            actor.pose.row0,
            actor.pose.row1,
            actor.pose.row2,
          ),
        );
        car.poseEpoch = (car.poseEpoch ?? 0) + 1;
        this.simulation.sync(car);
        this.onFallback(car);
      },
    });
    return runtime.run(speed);
  }

  private pose({
    position,
    orientation,
  }: Pick<SimulatedCar["state"], "position" | "orientation">): NativeActorPose {
    return {
      row0: stored(new Vector3(1, 0, 0).applyQuaternion(orientation)),
      row1: stored(new Vector3(0, 1, 0).applyQuaternion(orientation)),
      row2: stored(new Vector3(0, 0, 1).applyQuaternion(orientation)),
      position: stored(position),
    };
  }
}
