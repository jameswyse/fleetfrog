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
} from "three";

import type { ReadModel } from "./readModel.ts";

export const modelViews = {
  corner: { name: "Corner", from: [1, -1.2, 0.9] },
  front: { name: "Front", from: [0, -1, 0] },
  side: { name: "Side", from: [1, 0, 0] },
  top: { name: "Top", from: [0, -0.001, 1] },
} as const;
export type ModelView = keyof typeof modelViews;

const fieldOfView = 35;
const margin = 1.15;
const turningError = 1e-9;

const hasOwnColor = ({ material }: Mesh) =>
  (material instanceof MeshPhongMaterial || material instanceof MeshStandardMaterial) &&
  material.map === null &&
  material.name !== Loader.DEFAULT_MATERIAL_NAME;

export function modelScene({ model, meshes }: ReadModel) {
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

  const wholeModelDistance = () => {
    const half = Math.tan(((fieldOfView / 2) * Math.PI) / 180) * Math.min(1, camera.aspect);

    return (radius / Math.sin(Math.atan(half))) * margin;
  };

  return {
    scene,
    camera,
    center,
    radius,
    size: size.toArray().map((side) => (side < radius * turningError ? 0 : side)),
    wholeModelDistance,
    standAt: (view: ModelView) => {
      const [x, y, z] = modelViews[view].from;
      camera.position.set(x, y, z).setLength(wholeModelDistance()).add(center);
    },
    close: () => {
      for (const { geometry, material } of meshes) {
        geometry.dispose();
        [material].flat().forEach((used) => used.dispose());
      }
    },
  };
}
