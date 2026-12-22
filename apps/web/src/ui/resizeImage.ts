import { Effect, Predicate, Schema } from "effect";

import { imageMediaTypes } from "@fleetfrog/protocol/domain/uploadedImage";

import type { ImageMediaType } from "@fleetfrog/protocol/domain/uploadedImage";

const side = 256;

function isImageMediaType(type: string): type is ImageMediaType {
  return imageMediaTypes.some((known) => known === type);
}

function frame({ width, height }: ImageBitmap, fit: "cover" | "contain") {
  if (fit === "cover") {
    const crop = Math.min(width, height);

    return {
      left: (width - crop) / 2,
      top: (height - crop) / 2,
      sourceWidth: crop,
      sourceHeight: crop,
      width: side,
      height: side,
    };
  }

  const scale = Math.min(1, side / Math.max(width, height));

  return {
    left: 0,
    top: 0,
    sourceWidth: width,
    sourceHeight: height,
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export class UnreadableImage extends Schema.TaggedError<
  UnreadableImage,
  { readonly brand: unique symbol }
>()("UnreadableImage", {}) {}

const readImage = <A>(read: () => Promise<A>) =>
  Effect.tryPromise({ try: read, catch: () => new UnreadableImage() });

export const drawImage = <A>(file: File, draw: (bitmap: ImageBitmap) => A | null) =>
  Effect.acquireUseRelease(
    readImage(() => createImageBitmap(file)),
    (bitmap) => Effect.try({ try: () => draw(bitmap), catch: () => new UnreadableImage() }),
    (bitmap) => Effect.sync(() => bitmap.close()),
  ).pipe(Effect.filterOrFail(Predicate.isNotNull, () => new UnreadableImage()));

export const resizeImage = Effect.fnUntraced(function* (file: File, fit: "cover" | "contain") {
  const canvas = yield* drawImage(file, (bitmap) => {
    const { left, top, sourceWidth, sourceHeight, width, height } = frame(bitmap, fit);
    const resized = new OffscreenCanvas(width, height);
    const context = resized.getContext("2d");
    context?.drawImage(bitmap, left, top, sourceWidth, sourceHeight, 0, 0, width, height);

    return context && resized;
  });

  const blob = yield* readImage(() => canvas.convertToBlob({ type: "image/webp", quality: 0.9 }));
  const { type } = blob;

  if (!isImageMediaType(type)) {
    return yield* new UnreadableImage();
  }

  const data = yield* readImage(() => blob.arrayBuffer());

  return { mediaType: type, data: new Uint8Array(data) };
});
