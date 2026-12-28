import { createHash } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { uploadPart } from "./FileUpload.ts";

const path = "recording.bin";
const prefix = new Uint8Array(3 * 1024 * 1024 + 7).fill(42);
const tail = new Uint8Array(5 * 1024 * 1024).fill(15);
const file = new File([prefix, tail], path);

test("a dashboard retry proves exactly the prefix and sends only the remaining bytes", async () => {
  const { headers, body } = await Effect.runPromise(uploadPart({ file, path }, prefix.length));
  assert.equal(headers.get("Upload-Offset"), String(prefix.length));
  assert.equal(
    headers.get("Upload-Prefix-SHA256"),
    createHash("sha256").update(prefix).digest("hex"),
  );
  assert.deepEqual(new Uint8Array(await body.arrayBuffer()), tail);
});

test("the dashboard recomputes the proof for a changed file and drops it for a full restart", async () => {
  const changed = new File([new Uint8Array(prefix.length), tail], path);
  const part = await Effect.runPromise(uploadPart({ file, path }, prefix.length));
  const retry = await Effect.runPromise(uploadPart({ file: changed, path }, prefix.length));
  assert.notEqual(
    retry.headers.get("Upload-Prefix-SHA256"),
    part.headers.get("Upload-Prefix-SHA256"),
  );
  const whole = await Effect.runPromise(uploadPart({ file: changed, path }, 0));
  assert.equal(whole.headers.has("Upload-Prefix-SHA256"), false);
  assert.equal(whole.headers.has("Upload-Offset"), false);
  assert.equal(whole.body, changed);
});
