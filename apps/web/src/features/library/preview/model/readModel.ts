import {
  Group,
  InstancedMesh,
  Loader,
  LoadingManager,
  Mesh,
  MeshStandardMaterial,
  type BufferGeometry,
  type Object3D,
} from "three";
import { unzipSync } from "three/addons/libs/fflate.module.js";
import { ThreeMFLoader } from "three/addons/loaders/3MFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";

import { largestModel, largestUnpacked, ModelTooLarge, mostTriangles } from "./modelLimits.ts";
import { isMesh, readGltf, type ReadBeside } from "./readGltf.ts";

export type ModelFormat = "stl" | "3mf" | "obj" | "glb" | "gltf";

const stlHeaderBytes = 84;
const stlTriangleBytes = 50;
const textStart = "solid";
const lastTextStart = 4;
const mostObjCorners = (largestModel / stlTriangleBytes) * 3;

const objectId =
  /<(?:\w+:)?object(?:\s+(?!id\s*=)[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s+id\s*=\s*["']([^"']+)/gu;

const emptyPicture = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const withoutTextures = new LoadingManager().setURLModifier(() => emptyPicture);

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

const isModelPart = (name: string) => name.endsWith(".model");

function requireDistinctObjects(parts: readonly Uint8Array[]) {
  const seen = new Set<string>();

  for (const part of parts) {
    for (const [, id = ""] of new TextDecoder().decode(part).matchAll(objectId)) {
      if (seen.has(id)) {
        throw new Error("Parts of the 3MF file share an object ID.");
      }

      seen.add(id);
    }
  }
}

function check3mf(bytes: ArrayBuffer) {
  const file = new Uint8Array(bytes);
  let unpacked = 0;
  let parts = 0;

  unzipSync(file, {
    filter: ({ name, originalSize }) => {
      unpacked += originalSize;
      parts += isModelPart(name) ? 1 : 0;

      return false;
    },
  });

  if (unpacked > largestUnpacked) {
    throw new ModelTooLarge();
  }

  if (parts > 1) {
    requireDistinctObjects(
      Object.values(unzipSync(file, { filter: ({ name }) => isModelPart(name) })),
    );
  }
}

function countTriangles({ index, attributes: { position } }: BufferGeometry) {
  return position === undefined ? 0 : (index ?? position).count / 3;
}

const lineFeed = 10;
const carriageReturn = 13;
const backslash = 92;
const face = 102;
const polyline = 108;
const point = 112;
const object = 111;
const group = 103;
const usesMaterial = 117;
const startsPart = new Set([object, group, usesMaterial]);
const partCost = 100;
const spaces = /\s/u;

function cornersBuilt(lineStart: number, corners: number) {
  if (lineStart === face) {
    return Math.max(0, corners - 2) * 3;
  }

  if (lineStart === polyline) {
    return Math.max(0, corners - 1) * 2;
  }

  return lineStart === point ? Math.max(1, corners) : 0;
}

function weighObj(text: string) {
  let drawn = 0;
  let other = 0;
  let lineStart = 0;
  let corners = 0;
  let inCorner = false;

  const endLine = () => {
    const built = cornersBuilt(lineStart, corners);

    drawn += built;
    other += built > 0 || lineStart === 0 ? 0 : startsPart.has(lineStart) ? partCost : 1;
    lineStart = 0;
    corners = 0;
    inCorner = false;
  };

  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    const next = text.charCodeAt(index + 1);
    const continuesAfter = next === carriageReturn ? text.charCodeAt(index + 2) : next;

    if (code === backslash && continuesAfter === lineFeed) {
      index += next === carriageReturn ? 2 : 1;
    } else if (code === lineFeed) {
      endLine();
    } else if ((code <= 32 || code >= 160) && spaces.test(text.charAt(index))) {
      inCorner = false;
    } else if (lineStart === 0) {
      lineStart = code;
    } else if (!inCorner) {
      inCorner = true;
      corners += 1;
    }
  }

  endLine();

  return Math.max(drawn, other);
}

function readObj(bytes: ArrayBuffer) {
  const text = new TextDecoder().decode(bytes);

  if (weighObj(text) > mostObjCorners) {
    throw new ModelTooLarge();
  }

  const model = new OBJLoader().parse(text);
  const uncolored = new MeshStandardMaterial({ name: Loader.DEFAULT_MATERIAL_NAME });

  model.traverse((part) => {
    if (isMesh(part)) {
      part.material = uncolored;
    }
  });

  return model;
}

function upright(model: Object3D) {
  model.rotation.x = Math.PI / 2;
  model.updateMatrixWorld(true);

  return model;
}

const readers: Record<
  ModelFormat,
  (bytes: ArrayBuffer, readBeside: ReadBeside) => Object3D | Promise<Object3D>
> = {
  stl: (bytes) => {
    checkStl(bytes);

    return new Group().add(new Mesh(new STLLoader().parse(bytes)));
  },
  "3mf": (bytes) => {
    check3mf(bytes);

    return new ThreeMFLoader(withoutTextures).parse(bytes);
  },
  obj: (bytes) => upright(readObj(bytes)),
  glb: (bytes, readBeside) => readGltf(bytes, readBeside).then(upright),
  gltf: (bytes, readBeside) => readGltf(bytes, readBeside).then(upright),
};

const mostDrawn: Partial<Record<ModelFormat, number>> = { glb: mostTriangles, gltf: mostTriangles };

export async function readModel(bytes: ArrayBuffer, format: ModelFormat, readBeside: ReadBeside) {
  const model = await readers[format](bytes, readBeside);
  const meshes: Mesh[] = [];

  model.traverse((part) => {
    if (isMesh(part) && part.geometry.hasAttribute("position")) {
      meshes.push(part);
    }
  });

  const triangles = meshes.map(
    (mesh) => countTriangles(mesh.geometry) * (mesh instanceof InstancedMesh ? mesh.count : 1),
  );

  if (triangles.reduce((total, count) => total + count, 0) > (mostDrawn[format] ?? Infinity)) {
    throw new ModelTooLarge();
  }

  if (triangles.every((count) => count === 0)) {
    throw new Error("The file has no shapes to show.");
  }

  return { model, meshes };
}

export type ReadModel = Awaited<ReturnType<typeof readModel>>;
