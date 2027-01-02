import { pictureOf } from "./pictureOf.ts";

import type { ModelFormat } from "./readModel.ts";

const draw = async (bytes: ArrayBuffer, format: ModelFormat) => {
  try {
    postMessage(await pictureOf(bytes, format));
  } catch (cause) {
    reportError(cause);
  }
};

addEventListener(
  "message",
  ({ data }: MessageEvent<{ bytes: ArrayBuffer; format: ModelFormat }>) => {
    void draw(data.bytes, data.format);
  },
);
