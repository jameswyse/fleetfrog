import { WebGLRenderer } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

import { pictureHeight, pictureWidth, takePicture } from "../takePicture.ts";
import { modelScene, type ModelView } from "./modelScene.ts";

import type { ReadModel } from "./readModel.ts";

export function drawModel(read: ReadModel, container: HTMLElement) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true });

  const { scene, camera, center, radius, size, wholeModelDistance, standAt, close } =
    modelScene(read);

  const canvas = renderer.domElement;
  canvas.className = "block size-full cursor-grab active:cursor-grabbing";
  container.replaceChildren(canvas);

  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = radius / 10;
  controls.maxDistance = radius * 20;

  const leaveScrolling = (pageScrolls: boolean) => {
    controls.enableZoom = !pageScrolls;
    canvas.style.touchAction = pageScrolls ? "pan-y" : "none";
  };

  const render = () => renderer.render(scene, camera);

  const look = (view: ModelView) => {
    controls.target.copy(center);
    standAt(view);
    controls.update();
    render();
  };

  const zoom = (factor: number) => {
    const offset = camera.position.clone().sub(controls.target);

    offset.setLength(
      Math.min(controls.maxDistance, Math.max(controls.minDistance, offset.length() / factor)),
    );
    camera.position.copy(controls.target).add(offset);
    controls.update();
    render();
  };

  const turn = (across: number, up: number) => {
    controls.rotateLeft(across);
    controls.rotateUp(-up);
  };

  const move = (across: number, up: number) => {
    controls.pan(across, -up);
    render();
  };

  const resize = (width: number, height: number, pixelRatio: number) => {
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    const before = wholeModelDistance();
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    zoom(before / wholeModelDistance());
  };

  const fit = () => {
    const { clientWidth, clientHeight } = container;

    if (clientWidth > 0 && clientHeight > 0) {
      resize(clientWidth, clientHeight, Math.min(globalThis.devicePixelRatio, 2));
    }
  };

  const picture = () => {
    resize(pictureWidth, pictureHeight, 1);
    look("corner");

    const taken = renderer.getContext().isContextLost()
      ? Promise.resolve(null)
      : takePicture(canvas);

    fit();
    look("corner");

    return taken;
  };

  fit();
  look("corner");
  controls.addEventListener("change", render);
  const resized = new ResizeObserver(fit);
  resized.observe(container);

  return {
    size,
    look,
    zoom,
    turn,
    move,
    leaveScrolling,
    picture,
    close: () => {
      resized.disconnect();
      controls.dispose();

      close();
      renderer.dispose();
      renderer.forceContextLoss();
      container.replaceChildren();
    },
  };
}
