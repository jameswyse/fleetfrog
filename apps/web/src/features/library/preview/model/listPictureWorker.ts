import { Schema } from "effect";

import { ListPictureRequest } from "./listPictureRequest.ts";
import { pictureOf } from "./pictureOf.ts";

const draw = async (request: unknown) => {
  try {
    const { bytes, format } = Schema.decodeUnknownSync(ListPictureRequest)(request);

    postMessage(await pictureOf(bytes, format));
  } catch (cause) {
    reportError(cause);
  }
};

addEventListener("message", ({ data }: MessageEvent<unknown>) => {
  void draw(data);
});
