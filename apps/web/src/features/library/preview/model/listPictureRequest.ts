import { Schema } from "effect";

export const ListFormat = Schema.Literals(["stl", "obj", "glb"]);

export const ListPictureRequest = Schema.Struct({
  bytes: Schema.instanceOf(ArrayBuffer),
  format: ListFormat,
});
