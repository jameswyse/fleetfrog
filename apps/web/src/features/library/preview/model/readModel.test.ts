import { zipSync } from "three/addons/libs/fflate.module.js";
import { assert, test } from "ubqtest";

import { ModelTooLarge, readModel } from "./readModel.ts";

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

test("a binary STL is read even when its header starts like a text one", () => {
  const { meshes } = readModel(binaryStl("solid lid", 1), "stl");

  assert.deepEqual(
    meshes.map(({ geometry }) => [...geometry.getAttribute("position").array]),
    [corners],
  );
});

for (const header of ["lid", "SOLID lid", "      solid lid"]) {
  test(`an STL headed "${header}" that claims more triangles than it holds is refused before it's read`, () => {
    assert.throws(() => readModel(binaryStl(header, 1_000_000), "stl"), /incomplete/);
  });
}

test("a 3MF that would unpack to more than the page can hold is refused before it's unpacked", () => {
  assert.throws(() => readModel(zipUnpackingTo(1_000_000_000, 1_000_000), "3mf"), ModelTooLarge);
});

test("a 3MF whose parts share an object ID is refused, because one part would show in place of another", () => {
  const part = (id: string) =>
    new TextEncoder().encode(`<model><resources><object ${id} type="model"/></resources></model>`);

  const file = zipSync({
    "3D/3dmodel.model": part('id="2"'),
    "3D/Objects/lid.model": part(`name="lid id = '8'" id="1"`),
    "3D/Objects/base.model": part('id = "1"'),
  });

  assert.throws(() => readModel(file.buffer, "3mf"), /share an object ID/);
});
