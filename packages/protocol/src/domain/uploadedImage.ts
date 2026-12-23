import { Schema } from "effect";

export const imageMediaTypes = ["image/png", "image/jpeg", "image/webp"] as const;
export const ImageMediaType = Schema.Literals(imageMediaTypes);
export type ImageMediaType = typeof ImageMediaType.Type;
export const maximumImageBytes = 512 * 1024;

export const UploadedImage = Schema.Struct({
  mediaType: ImageMediaType,
  data: Schema.Uint8Array,
});
export type UploadedImage = typeof UploadedImage.Type;
