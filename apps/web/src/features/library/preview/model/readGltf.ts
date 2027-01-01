import { Schema } from "effect";
import {
  Color,
  Group,
  Light,
  LinearSRGBColorSpace,
  Loader,
  LoadingManager,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
} from "three";
import {
  GLTFLoader,
  type GLTFLoaderPlugin,
  type GLTFParser,
} from "three/addons/loaders/GLTFLoader.js";

import { largestUnpacked, ModelTooLarge } from "./modelLimits.ts";

export type ReadBeside = (url: string) => Promise<ArrayBuffer>;

const SavedScene = Schema.Struct({
  buffers: Schema.optional(Schema.Array(Schema.Struct({ uri: Schema.optional(Schema.String) }))),
  bufferViews: Schema.optional(
    Schema.Array(
      Schema.Struct({
        buffer: Schema.Int,
        byteOffset: Schema.optional(Schema.Int),
        byteLength: Schema.optional(Schema.Int),
      }),
    ),
  ),
  accessors: Schema.optional(
    Schema.Array(
      Schema.Struct({
        bufferView: Schema.optional(Schema.Int),
        sparse: Schema.optional(Schema.Unknown),
        count: Schema.optional(Schema.Int),
        type: Schema.optional(Schema.String),
        componentType: Schema.optional(Schema.Int),
      }),
    ),
  ),
  materials: Schema.optional(
    Schema.Array(
      Schema.Struct({
        pbrMetallicRoughness: Schema.optional(
          Schema.Struct({
            baseColorFactor: Schema.optional(Schema.Array(Schema.Finite)),
            baseColorTexture: Schema.optional(Schema.Unknown),
          }),
        ),
      }),
    ),
  ),
});

const itemSizes = new Map([
  ["SCALAR", 1],
  ["VEC2", 2],
  ["VEC3", 3],
  ["VEC4", 4],
  ["MAT2", 4],
  ["MAT3", 9],
]);

const largestItem = 16;

const byteSizes = new Map([
  [5120, 1],
  [5121, 1],
  [5122, 2],
  [5123, 2],
]);

const largestNumber = 4;
const nowhere = "data:,";
const withoutRequests = new LoadingManager().setURLModifier(() => nowhere);
const embedded = /^data:[^,]*;base64,/iu;
const colorFromFile = "color from the file";

function embeddedBytes(url: string) {
  const binary = atob(url.replace(embedded, ""));
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes.buffer;
}

const savedFiles =
  (readBeside: ReadBeside) =>
  (parser: GLTFParser): GLTFLoaderPlugin => {
    const {
      buffers = [],
      bufferViews = [],
      accessors = [],
      materials = [],
    } = Schema.decodeUnknownSync(SavedScene)(parser.json);

    const copied = bufferViews.map(({ byteLength = 0 }) => byteLength);

    const filled = accessors
      .filter(({ bufferView, sparse }) => bufferView === undefined || sparse !== undefined)
      .map(
        ({ count = 0, type = "", componentType = 0 }) =>
          count *
          (itemSizes.get(type) ?? largestItem) *
          (byteSizes.get(componentType) ?? largestNumber),
      );

    const unpacked = [...copied, ...filled].reduce((total, bytes) => total + Math.max(0, bytes), 0);

    if (unpacked > largestUnpacked) {
      throw new ModelTooLarge();
    }

    const read = new Map<string, Promise<ArrayBuffer>>();

    const bytesAt = (url: string) => {
      const reading =
        read.get(url) ??
        (embedded.test(url) ? Promise.resolve(embeddedBytes(url)) : readBeside(url));

      read.set(url, reading);

      return reading;
    };

    return {
      name: "FLEETFROG_saved_files",
      loadBufferView: (index) => {
        const { buffer = -1, byteOffset = 0, byteLength = 0 } = bufferViews[index] ?? {};
        const url = buffers[buffer]?.uri;

        return url === undefined
          ? null
          : bytesAt(url).then((bytes) => bytes.slice(byteOffset, byteOffset + byteLength));
      },
      loadMaterial: (index) => {
        const { baseColorFactor: [red = 1, green = 1, blue = 1] = [], baseColorTexture } =
          materials[index]?.pbrMetallicRoughness ?? {};

        return Promise.resolve(
          new MeshStandardMaterial({
            name: baseColorTexture === undefined ? colorFromFile : Loader.DEFAULT_MATERIAL_NAME,
            color: new Color().setRGB(red, green, blue, LinearSRGBColorSpace),
            roughness: 0.75,
            flatShading: true,
          }),
        );
      },
    };
  };

export const isMesh = (part: Object3D): part is Mesh => part instanceof Mesh;

const hasColorFromFile = ({ material }: Mesh) =>
  material instanceof MeshStandardMaterial && material.name === colorFromFile;

export async function readGltf(bytes: ArrayBuffer, readBeside: ReadBeside) {
  const { scene } = await new GLTFLoader(withoutRequests)
    .register(savedFiles(readBeside))
    .parseAsync(bytes, "");

  const model = new Group().add(scene);
  const uncolored = new MeshStandardMaterial({ name: Loader.DEFAULT_MATERIAL_NAME });

  model.traverse((part) => {
    if (part instanceof Light) {
      part.intensity = 0;
    } else if (isMesh(part) && !hasColorFromFile(part)) {
      part.material = uncolored;
    }
  });

  return model;
}
