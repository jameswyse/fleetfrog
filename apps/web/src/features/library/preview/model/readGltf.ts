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
      materials = [],
    } = Schema.decodeUnknownSync(SavedScene)(parser.json);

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
  const lights: Object3D[] = [];

  model.traverse((part) => {
    if (part instanceof Light) {
      lights.push(part);
    } else if (isMesh(part) && !hasColorFromFile(part)) {
      part.material = uncolored;
    }
  });

  for (const light of lights) {
    light.removeFromParent();
  }

  return model;
}
