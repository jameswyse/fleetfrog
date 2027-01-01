import { Box3, Light, Loader, Vector3 } from "three";
import { zipSync } from "three/addons/libs/fflate.module.js";
import { assert, test } from "ubqtest";

import { ModelTooLarge } from "./modelLimits.ts";
import { readModel as readSaved, type ModelFormat } from "./readModel.ts";

import type { ReadBeside } from "./readGltf.ts";

const nothingBeside: ReadBeside = () =>
  Promise.reject(new Error("Nothing is saved beside this file."));

const readModel = (bytes: ArrayBuffer, format: ModelFormat, readBeside = nothingBeside) =>
  readSaved(bytes, format, readBeside);

const corners = [0, 0, 0, 10, 0, 0, 0, 20, 0];

function binaryStl(header: string, claimedTriangles: number) {
  const file = new Uint8Array(80 + 4 + 50);
  const view = new DataView(file.buffer);
  file.set(new TextEncoder().encode(header));
  view.setUint32(80, claimedTriangles, true);
  corners.forEach((value, index) => {
    view.setFloat32(96 + index * 4, value, true);
  });

  return file.buffer;
}

function zipUnpackingTo(unpackedBytes: number, packedBytes: number) {
  const file = zipSync({ "3D/3dmodel.model": [new Uint8Array(packedBytes), { level: 0 }] });
  const view = new DataView(file.buffer);
  const entry = view.getUint32(file.byteLength - 6, true);
  const deflated = 8;
  view.setUint16(entry + 10, deflated, true);
  view.setUint32(entry + 24, unpackedBytes, true);

  return file.buffer;
}

test("a binary STL is read even when its header starts like a text one", async () => {
  const { meshes } = await readModel(binaryStl("solid lid", 1), "stl");

  assert.deepEqual(
    meshes.map(({ geometry }) => [...geometry.getAttribute("position").array]),
    [corners],
  );
});

for (const header of ["lid", "SOLID lid", "      solid lid"]) {
  test(`an STL headed "${header}" that claims more triangles than it holds is refused before it's read`, async () => {
    await assert.rejects(readModel(binaryStl(header, 1_000_000), "stl"), /incomplete/);
  });
}

test("a 3MF that would unpack to more than the page can hold is refused before it's unpacked", async () => {
  await assert.rejects(readModel(zipUnpackingTo(1_000_000_000, 1_000_000), "3mf"), ModelTooLarge);
});

test("a 3MF whose parts share an object ID is refused, because one part would show in place of another", async () => {
  const part = (id: string) =>
    new TextEncoder().encode(`<model><resources><object ${id} type="model"/></resources></model>`);

  const file = zipSync({
    "3D/3dmodel.model": part('id="2"'),
    "3D/Objects/lid.model": part(`name="lid id = '8'" id="1"`),
    "3D/Objects/base.model": part('id = "1"'),
  });

  await assert.rejects(readModel(file.buffer, "3mf"), /share an object ID/);
});

const text = (written: string) => new TextEncoder().encode(written).buffer;

const sizeOf = ({ model }: Awaited<ReturnType<typeof readModel>>) =>
  new Box3()
    .setFromObject(model, true)
    .getSize(new Vector3())
    .toArray()
    .map((length) => Math.round(length));

test("an OBJ stands the right way up and never takes a colour from the materials it names", async () => {
  const read = await readModel(
    text(
      "mtllib https://example.com/lid.mtl\nusemtl brass\nv 0 0 0\nv 10 0 0\nv 0 20 0\nf 1 2 3\n",
    ),
    "obj",
  );

  assert.deepEqual(sizeOf(read), [10, 0, 20]);
  assert.deepEqual(
    read.meshes.map(({ material }) => [material].flat().map(({ name }) => name)),
    [[Loader.DEFAULT_MATERIAL_NAME]],
  );
});

const triangle = new Float32Array(corners);

type SavedBuffer = { readonly uri?: string };

type SavedMaterial = {
  readonly pbrMetallicRoughness?: {
    readonly baseColorFactor?: ReadonlyArray<number>;
    readonly baseColorTexture?: { readonly index: number };
  };
};

type SavedClaim = {
  readonly accessors?: ReadonlyArray<{
    bufferView?: number;
    componentType: number;
    count: number;
    type: string;
    sparse?: object;
  }>;
  readonly bufferViews?: ReadonlyArray<{
    buffer: number;
    byteOffset?: number;
    byteLength: number;
    byteStride?: number;
  }>;
  readonly nodes?: ReadonlyArray<{ mesh: number; extensions: object }>;
};

const scene = (buffer: SavedBuffer, material: SavedMaterial = {}) =>
  JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [material],
    textures: [{ source: 0 }],
    images: [{ uri: "https://example.com/brass.png" }],
    buffers: [{ byteLength: triangle.byteLength, ...buffer }],
    bufferViews: [{ buffer: 0, byteLength: triangle.byteLength }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [10, 20, 0],
      },
    ],
  });

function glb(json: string, body: Uint8Array) {
  const words = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 4) * 4));
  const file = new Uint8Array(12 + 8 + words.byteLength + 8 + body.byteLength);
  const view = new DataView(file.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, file.byteLength, true);
  view.setUint32(12, words.byteLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  file.set(words, 20);
  view.setUint32(20 + words.byteLength, body.byteLength, true);
  view.setUint32(24 + words.byteLength, 0x004e4942, true);
  file.set(body, 28 + words.byteLength);

  return file.buffer;
}

const colorsOf = ({ meshes }: Awaited<ReturnType<typeof readModel>>) =>
  meshes.map(({ material }) =>
    [material].flat().map((used) => [used.name === Loader.DEFAULT_MATERIAL_NAME, used.type]),
  );

test("a GLB shows the shapes packed inside it, upright and in the colour its material gives", async () => {
  const read = await readModel(
    glb(
      scene({}, { pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }),
      new Uint8Array(triangle.buffer),
    ),
    "glb",
  );

  assert.deepEqual(sizeOf(read), [10, 0, 20]);
  assert.deepEqual(colorsOf(read), [[[false, "MeshStandardMaterial"]]]);
});

test("a glTF reads its shapes from the file saved beside it, and asks for nothing else", async () => {
  const asked: string[] = [];

  const read = await readModel(
    text(
      scene({ uri: "parts/lid.bin" }, { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }),
    ),
    "gltf",
    (url) => {
      asked.push(url);

      return Promise.resolve(triangle.buffer.slice(0));
    },
  );

  assert.deepEqual(asked, ["parts/lid.bin"]);
  assert.deepEqual(sizeOf(read), [10, 0, 20]);
  assert.deepEqual(colorsOf(read), [[[true, "MeshStandardMaterial"]]]);
});

test("a glTF that carries its shapes inside itself needs no other file", async () => {
  const packed = btoa(String.fromCodePoint(...new Uint8Array(triangle.buffer)));

  const read = await readModel(
    text(scene({ uri: `data:application/octet-stream;base64,${packed}` })),
    "gltf",
  );

  assert.deepEqual(sizeOf(read), [10, 0, 20]);
});

test("a glTF whose shapes are somewhere that isn't saved with it can't be shown", async () => {
  await assert.rejects(
    readModel(text(scene({ uri: "https://example.com/lid.bin" })), "gltf"),
    /Nothing is saved beside/,
  );
});

test("an OBJ with more corners than the largest STL could hold is refused before it's read", async () => {
  await assert.rejects(
    readModel(text(`v 0 0 0\nf${" 1".repeat(9_000_001)}\n`), "obj"),
    ModelTooLarge,
  );

  await assert.rejects(
    readModel(text(`v 0 0 0\n${"p 1\\\r\n\u00a01\n".repeat(4_500_001)}`), "obj"),
    ModelTooLarge,
  );
});

test("an OBJ is weighed by what would be built from it, not by how it's written", async () => {
  await assert.rejects(
    readModel(text(`v 0 0 0\nf${" 1".repeat(3_000_003)}\n`), "obj"),
    ModelTooLarge,
  );

  await assert.rejects(readModel(text("o\n".repeat(90_001)), "obj"), ModelTooLarge);
  await assert.rejects(readModel(text("v\n".repeat(9_000_001)), "obj"), ModelTooLarge);

  assert.deepEqual(
    sizeOf(await readModel(text("v 0 0 0\nv 10 0 0\nv 10 20 0\nv 0 20 0\nf 1 2 3 4\n"), "obj")),
    [10, 0, 20],
  );
});

test("a glTF that claims more than the page can hold is refused before anything is set aside for it", async () => {
  const claiming = (claim: SavedClaim) =>
    readModel(text(JSON.stringify({ ...JSON.parse(scene({ uri: "lid.bin" })), ...claim })), "gltf");

  await assert.rejects(
    claiming({ accessors: [{ componentType: 5126, count: 100_000_000, type: "VEC3" }] }),
    ModelTooLarge,
  );

  await assert.rejects(
    claiming({
      bufferViews: [
        { buffer: 0, byteLength: 250_000_000 },
        { buffer: 0, byteLength: 250_000_000 },
      ],
    }),
    ModelTooLarge,
  );

  await assert.rejects(
    claiming({ bufferViews: [{ buffer: 0, byteOffset: 4, byteLength: -8 }] }),
    /byteLength/u,
  );

  await assert.rejects(
    claiming({
      bufferViews: [{ buffer: 0, byteLength: 36, byteStride: 250_000_000 }],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 2,
          type: "VEC3",
          sparse: {
            count: 0,
            indices: { bufferView: 0, componentType: 5125 },
            values: { bufferView: 0 },
          },
        },
      ],
    }),
    ModelTooLarge,
  );

  await assert.rejects(
    claiming({
      accessors: [{ bufferView: 0, componentType: 5120, count: 7_000_000, type: "SCALAR" }],
      nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { SCALE: 0 } } } }],
    }),
    ModelTooLarge,
  );
});

test("a glTF that moves shows still, and nothing is read for its movement", async () => {
  const moving = JSON.stringify({
    ...JSON.parse(scene({})),
    animations: [
      {
        channels: [{ sampler: 0, target: { node: 0, path: "translation" } }],
        samplers: [{ input: 7, output: 7 }],
      },
    ],
  });

  assert.deepEqual(
    sizeOf(await readModel(glb(moving, new Uint8Array(triangle.buffer)), "glb")),
    [10, 0, 20],
  );
});

test("a glTF that shows one heavy shape more times than the page can draw is refused", async () => {
  const indexed = 3_000_000;
  const body = new Uint8Array(indexed + triangle.byteLength);
  body.set(new Uint8Array(triangle.buffer), indexed);

  const heavy = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: Array.from({ length: 21 }, (_, index) => index) }],
    nodes: Array.from({ length: 21 }, () => ({ mesh: 0 })),
    meshes: [{ primitives: [{ attributes: { POSITION: 1 }, indices: 0 }] }],
    buffers: [{ byteLength: body.byteLength }],
    bufferViews: [
      { buffer: 0, byteLength: indexed },
      { buffer: 0, byteOffset: indexed, byteLength: triangle.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5121, count: indexed, type: "SCALAR" },
      {
        bufferView: 1,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [10, 20, 0],
      },
    ],
  });

  await assert.rejects(readModel(glb(heavy, body), "glb"), ModelTooLarge);
});

test("a GLB that keeps positions and normals side by side still shows", async () => {
  const body = new Float32Array([0, 0, 0, 0, 0, 1, 10, 0, 0, 0, 0, 1, 0, 20, 0, 0, 0, 1]);

  const interleaved = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 } }] }],
    buffers: [{ byteLength: body.byteLength }],
    bufferViews: [{ buffer: 0, byteLength: body.byteLength, byteStride: 24 }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [10, 20, 0],
      },
      { bufferView: 0, byteOffset: 12, componentType: 5126, count: 3, type: "VEC3" },
    ],
  });

  assert.deepEqual(
    sizeOf(await readModel(glb(interleaved, new Uint8Array(body.buffer)), "glb")),
    [10, 0, 20],
  );
});

test("a glTF with a skeleton, or with a light that has parts under it, is measured the right way up", async () => {
  const weights = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  const body = new Uint8Array(triangle.byteLength + 24 + weights.byteLength);
  body.set(new Uint8Array(triangle.buffer));
  body.set(new Uint8Array(weights.buffer), triangle.byteLength + 24);

  const rigged = JSON.stringify({
    asset: { version: "2.0" },
    extensionsUsed: ["KHR_lights_punctual"],
    extensions: { KHR_lights_punctual: { lights: [{ type: "point" }] } },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { extensions: { KHR_lights_punctual: { light: 0 } }, children: [1] },
      { children: [2, 3] },
      { name: "bone" },
      { mesh: 0, skin: 0 },
    ],
    skins: [{ joints: [2] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }] }],
    buffers: [{ byteLength: body.byteLength }],
    bufferViews: [
      { buffer: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 24 },
      { buffer: 0, byteOffset: 60, byteLength: 48 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [10, 20, 0],
      },
      { bufferView: 1, componentType: 5123, count: 3, type: "VEC4" },
      { bufferView: 2, componentType: 5126, count: 3, type: "VEC4" },
    ],
  });

  const shown = await readModel(glb(rigged, body), "glb");
  const lights: string[] = [];
  shown.model.traverse((part) => lights.push(...(part instanceof Light ? [part.type] : [])));

  assert.deepEqual(sizeOf(shown), [10, 0, 20]);
  assert.deepEqual(lights, []);
});
