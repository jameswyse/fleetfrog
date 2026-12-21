import { imageMediaTypes } from "@fleetfrog/protocol/domain/uploadedImage";

import type { ImageMediaType, UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";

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

export async function resizeImage(
  file: File,
  fit: "cover" | "contain",
): Promise<UploadedImage | null> {
  // oxlint-disable-next-line wyse/no-swallowed-errors -- The file isn't an image the browser can read.
  const bitmap = await createImageBitmap(file).catch(() => null);

  if (bitmap === null) {
    return null;
  }

  const { left, top, sourceWidth, sourceHeight, width, height } = frame(bitmap, fit);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");

  if (context === null) {
    return null;
  }

  context.drawImage(bitmap, left, top, sourceWidth, sourceHeight, 0, 0, width, height);
  bitmap.close();

  const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.9 });

  return isImageMediaType(blob.type)
    ? { mediaType: blob.type, data: new Uint8Array(await blob.arrayBuffer()) }
    : null;
}
