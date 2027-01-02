import { assert, test } from "ubqtest";

import { largestListModel, listFormat } from "./drawListPicture.ts";

test("a list draws a model that is one file of a modest size, and leaves the rest to the item's page", () => {
  assert.equal(listFormat({ mediaType: "model/stl", size: 84 }), "stl");
  assert.equal(listFormat({ mediaType: "model/gltf-binary", size: largestListModel }), "glb");
  assert.equal(listFormat({ mediaType: "model/obj", size: largestListModel + 1 }), undefined);
  assert.equal(listFormat({ mediaType: "model/gltf+json", size: 84 }), undefined);
  assert.equal(listFormat({ mediaType: "model/3mf", size: 84 }), undefined);
  assert.equal(listFormat({ mediaType: "image/png", size: 84 }), undefined);
});
