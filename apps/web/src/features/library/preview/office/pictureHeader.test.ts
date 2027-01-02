import { assert, test } from "ubqtest";

import { pictureHeader } from "./pictureHeader.ts";

const start = [0xff, 0xd8];

const frame = (height: number, width: number) => [
  0xff,
  0xc0,
  0,
  17,
  8,
  0,
  height,
  0,
  width,
  3,
  0,
  0,
];

const jpeg = (...segments: ReadonlyArray<ReadonlyArray<number>>) =>
  pictureHeader(Uint8Array.from([...start, ...segments.flat()]));

test("a JPEG's size is read from its first frame, past the segments before it", () => {
  assert.deepEqual(jpeg([0xff, 0xe0, 0, 4, 0, 0], [0xff, 0xdb, 0, 3, 0], frame(100, 200)), {
    type: "image/jpeg",
    width: 200,
    height: 100,
  });
});

test("a JPEG whose frame a browser could find somewhere else is not shown", () => {
  const hidden = frame(250, 250);

  assert.equal(jpeg([0xff, 0x00, 0, 2 + hidden.length, ...hidden], frame(1, 1)), null);
  assert.equal(jpeg([0xff, 0xe0, 0, 0], frame(1, 1)), null);
  assert.equal(jpeg([0xff, 0xd0], frame(1, 1)), null);
  assert.equal(jpeg([0xff, 0xda, 0, 2], frame(1, 1)), null);
});
