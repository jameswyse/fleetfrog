export interface PictureHeader {
  readonly type: "image/png" | "image/jpeg";
  readonly width: number;
  readonly height: number;
}

const pngStart = [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
];

const frames = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

const segments = new Set([0xc4, 0xcc, 0xdb, 0xdd, 0xfe]);
const isSkipped = (marker: number) => segments.has(marker) || (marker >= 0xe0 && marker <= 0xef);

const sized = (type: PictureHeader["type"], width: number, height: number): PictureHeader | null =>
  width > 0 && height > 0 ? { type, width, height } : null;

function jpegHeader(bytes: Uint8Array, view: DataView) {
  let at = 2;

  while (at + 9 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1] ?? 0;

    const length = view.getUint16(at + 2);

    if (marker === 0xff) {
      at += 1;
    } else if (frames.has(marker)) {
      return sized("image/jpeg", view.getUint16(at + 7), view.getUint16(at + 5));
    } else if (isSkipped(marker) && length >= 2) {
      at += 2 + length;
    } else {
      return null;
    }
  }

  return null;
}

export function pictureHeader(bytes: Uint8Array): PictureHeader | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (bytes.length >= 24 && pngStart.every((byte, place) => bytes[place] === byte)) {
    return sized("image/png", view.getUint32(16), view.getUint32(20));
  }

  return bytes[0] === 0xff && bytes[1] === 0xd8 ? jpegHeader(bytes, view) : null;
}
