import { drawModel } from "./drawModel.ts";
import { readModel, type ModelFormat } from "./readModel.ts";

const nothingBeside = () => Promise.reject(new Error("A list draws a model from one file."));

export async function pictureOf(bytes: ArrayBuffer, format: ModelFormat) {
  const drawn = drawModel(
    await readModel(bytes, format, nothingBeside),
    document.createElement("div"),
  );

  try {
    return await drawn.picture();
  } finally {
    drawn.close();
  }
}
