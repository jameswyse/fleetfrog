import { zstdCompressSync } from "node:zlib";

import { assert, test } from "ubqtest";

import { agentSerialization } from "./agentSerialization.ts";

const request = (id: number, options = {}) =>
  zstdCompressSync(
    JSON.stringify({
      _tag: "Request",
      id,
      tag: "Report",
      payload: "x".repeat(2_000_000),
      ...options,
    }),
  );

const answer = (requestId: number) => ({ _tag: "Exit", requestId, exit: { _tag: "Success" } });

test("an agent can't fill the hub's memory with small requests it hasn't had answered", () => {
  const parser = agentSerialization.makeUnsafe();

  for (const id of [1, 2, 3, 4]) {
    assert.match(parser.decode(request(id)), [{ id }]);
  }

  assert.throws(() => parser.decode(request(5)), { _tag: "MaxBufferSizeExceeded" });

  parser.encode(answer(2));
  assert.match(parser.decode(request(5)), [{ id: 5 }]);
  assert.throws(() => parser.decode(request(6)), { _tag: "MaxBufferSizeExceeded" });
});

test("a request can't be answered early to make room for more while the hub still holds it", () => {
  const parser = agentSerialization.makeUnsafe();
  const reused = { _tag: "Request", id: 1, tag: "Unknown", payload: null };

  parser.decode(request(1));

  assert.throws(() => parser.decode(JSON.stringify(reused)), /still being answered/u);
  assert.throws(
    () => parser.decode(JSON.stringify([{ ...reused, id: 2 }, reused])),
    /still being answered/u,
  );
  assert.throws(() => parser.decode(request(1)), /still being answered/u);
  assert.throws(() => parser.decode(request(3, { discard: true })), /discard/u);

  parser.encode(answer(1));
  assert.match(parser.decode(JSON.stringify(reused)), [{ id: 1 }]);
});

const uncompressedFrame = (text: string, windowLog: number) => {
  const header = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0, (windowLog - 10) << 3, 0, 0, 0]);

  header.writeUIntLE((text.length << 3) | 1, 6, 3);

  return Buffer.concat([header, Buffer.from(text)]);
};

test("a compressed message can't ask for more memory than the largest message needs", () => {
  const parser = agentSerialization.makeUnsafe();
  const message = JSON.stringify({ _tag: "Request", id: 1, tag: "Report", payload: null });

  assert.throws(() => parser.decode(uncompressedFrame(message, 27)), /memory/u);
  assert.match(parser.decode(uncompressedFrame(message, 21)), [{ id: 1 }]);
});
