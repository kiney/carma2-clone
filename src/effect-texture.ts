import { DataTexture } from "three";

/** Keep the mapped shader variant resident while a PIX frame is unavailable. */
export function createEmptyEffectTexture() {
  const texture = new DataTexture(new Uint8Array(4), 1, 1);
  texture.needsUpdate = true;
  return texture;
}
