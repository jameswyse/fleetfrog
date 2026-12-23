import {
  Box3,
  DirectionalLight,
  HemisphereLight,
  Loader,
  type Mesh,
  MeshPhongMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

import { pictureHeight, pictureWidth, takePicture } from "../takePicture.ts";
import { readModel, type ModelFormat } from "./readModel.ts";

export const modelViews = {
  corner: { name: "Corner", from: [1, -1.2, 0.9] },
  front: { name: "Front", from: [0, -1, 0] },
  side: { name: "Side", from: [1, 0, 0] },
  top: { name: "Top", from: [0, -0.001, 1] },
} as const;
export type ModelView = keyof typeof modelViews;

const fieldOfView = 35;
const margin = 1.15;

const hasOwnColor = ({ material }: Mesh) =>
  (material instanceof MeshPhongMaterial || material instanceof MeshStandardMaterial) &&
  material.map === null &&
  material.name !== Loader.DEFAULT_MATERIAL_NAME;

export function drawModel(bytes: ArrayBuffer, format: ModelFormat, container: HTMLElement) {
  const { model, meshes } = readModel(bytes, format);
  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  const plain = new MeshStandardMaterial({ color: 0x8fa3b8, roughness: 0.75, flatShading: true });

  const colored = new MeshStandardMaterial({
    roughness: 0.75,
    flatShading: true,
    vertexColors: true,
  });

  for (const mesh of meshes) {
    if (mesh.geometry.hasAttribute("color")) {
      mesh.material = colored;
    } else if (!hasOwnColor(mesh)) {
      mesh.material = plain;
    }
  }

  const bounds = new Box3().setFromObject(model, true);
  const center = bounds.getCenter(new Vector3());
  const size = bounds.getSize(new Vector3());
  const radius = Math.max(size.length() / 2, Number.EPSILON);

  const camera = new PerspectiveCamera(fieldOfView, 1, radius / 100, radius * 100);
  camera.up.set(0, 0, 1);
  const light = new DirectionalLight(0xffffff, 2.2);
  light.position.set(-0.4, 0.7, 1);
  camera.add(light);
  const scene = new Scene().add(model, camera, new HemisphereLight(0xffffff, 0x77808a, 1.4));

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

  const wholeModelDistance = () => {
    const half = Math.tan(((fieldOfView / 2) * Math.PI) / 180) * Math.min(1, camera.aspect);

    return (radius / Math.sin(Math.atan(half))) * margin;
  };

  const look = (view: ModelView) => {
    const [x, y, z] = modelViews[view].from;
    controls.target.copy(center);
    camera.position.set(x, y, z).setLength(wholeModelDistance()).add(center);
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
    const taken = takePicture(canvas);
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
    size: [size.x, size.y, size.z] as const,
    look,
    zoom,
    turn,
    move,
    leaveScrolling,
    picture,
    close: () => {
      resized.disconnect();
      controls.dispose();

      for (const { geometry, material } of meshes) {
        geometry.dispose();
        [material].flat().forEach((used) => used.dispose());
      }

      renderer.dispose();
      renderer.forceContextLoss();
      container.replaceChildren();
    },
  };
}
