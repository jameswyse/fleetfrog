import { Schema } from "effect";
import {
  AnimationClip,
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

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const SavedScene = Schema.Struct({
  buffers: Schema.optional(Schema.Array(Schema.Struct({ uri: Schema.optional(Schema.String) }))),
  bufferViews: Schema.optional(
    Schema.Array(
      Schema.Struct({
        buffer: Count,
        byteOffset: Schema.optional(Count),
        byteLength: Schema.optional(Count),
        byteStride: Schema.optional(Count),
      }),
    ),
  ),
  accessors: Schema.optional(
    Schema.Array(
      Schema.Struct({
        bufferView: Schema.optional(Count),
        sparse: Schema.optional(Schema.Unknown),
        count: Schema.optional(Count),
        type: Schema.optional(Schema.String),
        componentType: Schema.optional(Schema.Int),
      }),
    ),
  ),
  meshes: Schema.optional(
    Schema.Array(Schema.Struct({ primitives: Schema.optional(Schema.Array(Schema.Unknown)) })),
  ),
  nodes: Schema.optional(
    Schema.Array(
      Schema.Struct({
        mesh: Schema.optional(Count),
        extensions: Schema.optional(
          Schema.Struct({
            EXT_mesh_gpu_instancing: Schema.optional(
              Schema.Struct({ attributes: Schema.optional(Schema.Record(Schema.String, Count)) }),
            ),
          }),
        ),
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
const placementBytes = 64;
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

type SavedFiles = GLTFLoaderPlugin & { loadAnimation: () => Promise<AnimationClip> };

const savedFiles =
  (readBeside: ReadBeside) =>
  (parser: GLTFParser): SavedFiles => {
    const {
      buffers = [],
      bufferViews = [],
      accessors = [],
      meshes = [],
      nodes = [],
      materials = [],
    } = Schema.decodeUnknownSync(SavedScene)(parser.json);

    const copied = bufferViews.map(({ byteLength = 0 }) => byteLength);

    const filled = accessors
      .filter(({ bufferView, sparse }) => bufferView === undefined || sparse !== undefined)
      .map(
        ({ bufferView = -1, count = 0, type = "", componentType = 0 }) =>
          count *
          Math.max(
            bufferViews[bufferView]?.byteStride ?? 0,
            (itemSizes.get(type) ?? largestItem) * (byteSizes.get(componentType) ?? largestNumber),
          ),
      );

    const placed = nodes.map(({ mesh = -1, extensions }) => {
      const [first = -1] = Object.values(extensions?.EXT_mesh_gpu_instancing?.attributes ?? {});

      return (
        (accessors[first]?.count ?? 0) * (meshes[mesh]?.primitives?.length ?? 0) * placementBytes
      );
    });

    const unpacked = [...copied, ...filled, ...placed].reduce((total, bytes) => total + bytes, 0);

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
      loadAnimation: () => Promise.resolve(new AnimationClip()),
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
  const lights: Light[] = [];

  model.traverse((part) => {
    if (part instanceof Light) {
      lights.push(part);
    } else if (isMesh(part) && !hasColorFromFile(part)) {
      part.material = uncolored;
    }
  });

  for (const light of lights) {
    light.parent?.add(new Group().copy(light, false).add(...light.children));
    light.removeFromParent();
  }

  return model;
}
