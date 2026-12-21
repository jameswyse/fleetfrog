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

export async function resizeImage(file: File, fit: "cover" | "contain"): Promise<UploadedImage> {
  const bitmap = await createImageBitmap(file);
  const { left, top, sourceWidth, sourceHeight, width, height } = frame(bitmap, fit);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");

  if (context === null) {
    throw new Error("This browser can't resize images.");
  }

  context.drawImage(bitmap, left, top, sourceWidth, sourceHeight, 0, 0, width, height);
  bitmap.close();

  const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.9 });

  if (!isImageMediaType(blob.type)) {
    throw new Error(`This browser saved the image as ${blob.type}.`);
  }

  return { mediaType: blob.type, data: new Uint8Array(await blob.arrayBuffer()) };
}
