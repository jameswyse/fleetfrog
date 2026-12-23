import { Schema } from "effect";
import {
  BufferAttribute,
  Group,
  LoadingManager,
  Mesh,
  type BufferGeometry,
  type Object3D,
} from "three";
import { unzipSync } from "three/addons/libs/fflate.module.js";
import { ThreeMFLoader } from "three/addons/loaders/3MFLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";

export type ModelFormat = "stl" | "3mf";

export const largestModel = 150_000_000;

const stlHeaderBytes = 84;
const stlTriangleBytes = 50;
const textStart = "solid";
const lastTextStart = 4;
const largestUnpacked = 400_000_000;

const emptyPicture = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const withoutTextures = new LoadingManager().setURLModifier(() => emptyPicture);

export class ModelTooLarge extends Schema.TaggedError<
  ModelTooLarge,
  { readonly brand: unique symbol }
>()("ModelTooLarge", {}) {}

const isMesh = (part: Object3D): part is Mesh => part instanceof Mesh;

function checkStl(bytes: ArrayBuffer) {
  if (bytes.byteLength >= stlHeaderBytes) {
    const triangles = new DataView(bytes).getUint32(80, true);

    if (stlHeaderBytes + triangles * stlTriangleBytes === bytes.byteLength) {
      return;
    }
  }

  const start = new TextDecoder("latin1").decode(bytes.slice(0, lastTextStart + textStart.length));

  if (!start.includes(textStart)) {
    throw new Error("The STL file is incomplete.");
  }
}

function check3mf(bytes: ArrayBuffer) {
  let unpacked = 0;

  unzipSync(new Uint8Array(bytes), {
    filter: ({ originalSize }) => {
      unpacked += originalSize;

      return false;
    },
  });

  if (unpacked > largestUnpacked) {
    throw new ModelTooLarge();
  }
}

function countTriangles({ index, attributes: { position } }: BufferGeometry) {
  return position === undefined ? 0 : (index ?? position).count / 3;
}

export function readModel(bytes: ArrayBuffer, format: ModelFormat) {
  if (format === "stl") {
    checkStl(bytes);
  } else {
    check3mf(bytes);
  }

  const model =
    format === "stl"
      ? new Group().add(new Mesh(new STLLoader().parse(bytes)))
      : new ThreeMFLoader(withoutTextures).parse(bytes);

  const meshes: Mesh[] = [];

  model.traverse((part) => {
    if (isMesh(part) && part.geometry.getAttribute("position") instanceof BufferAttribute) {
      meshes.push(part);
    }
  });

  if (meshes.every(({ geometry }) => countTriangles(geometry) === 0)) {
    throw new Error("The file has no shapes to show.");
  }

  return { model, meshes };
}
