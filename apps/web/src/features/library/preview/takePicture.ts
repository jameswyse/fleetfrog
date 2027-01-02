import { Effect } from "effect";

import { imageMediaTypes, type UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";
import { maximumPreviewBytes } from "@fleetfrog/protocol/library/libraryItem";

export const pictureWidth = 480;
export const pictureHeight = 288;

export async function savedPicture(taken: Blob | null): Promise<UploadedImage | null> {
  const mediaType = imageMediaTypes.find((known) => known === taken?.type);

  return taken === null || mediaType === undefined || taken.size > maximumPreviewBytes
    ? null
    : { mediaType, data: new Uint8Array(await taken.arrayBuffer()) };
}

export const pictureType = "image/webp";
export const pictureQuality = 0.85;

export async function takePicture(canvas: HTMLCanvasElement) {
  return savedPicture(
    await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, pictureType, pictureQuality);
    }),
  );
}

export const optionalPicture = (picture: () => Promise<UploadedImage | null>) =>
  Effect.tryPromise({ try: picture, catch: () => null }).pipe(
    Effect.match({ onSuccess: (taken) => taken, onFailure: (none) => none }),
  );
