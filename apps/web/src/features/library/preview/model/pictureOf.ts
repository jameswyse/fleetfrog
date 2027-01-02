import { WebGLRenderer } from "three";

import {
  pictureHeight,
  pictureQuality,
  pictureType,
  pictureWidth,
  savedPicture,
} from "../takePicture.ts";
import { modelScene } from "./modelScene.ts";
import { readModel, type ModelFormat } from "./readModel.ts";

const nothingBeside = () => Promise.reject(new Error("A list draws a model from one file."));

export async function pictureOf(bytes: ArrayBuffer, format: ModelFormat) {
  const read = await readModel(bytes, format, nothingBeside);
  const canvas = new OffscreenCanvas(pictureWidth, pictureHeight);
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  const { scene, camera, center, standAt } = modelScene(read);

  camera.aspect = pictureWidth / pictureHeight;
  camera.updateProjectionMatrix();
  standAt("corner");
  camera.lookAt(center);
  renderer.render(scene, camera);

  return renderer.getContext().isContextLost()
    ? null
    : savedPicture(await canvas.convertToBlob({ type: pictureType, quality: pictureQuality }));
}
