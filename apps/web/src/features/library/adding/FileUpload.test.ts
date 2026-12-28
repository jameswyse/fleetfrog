import { createHash } from "node:crypto";
import { registerHooks } from "node:module";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { uploadPart, uploadRefusal } from "./FileUpload.ts";
import { describeRefusal, mayPass } from "./startSave.ts";

const path = "recording.bin";
const prefix = new Uint8Array(3 * 1024 * 1024 + 7).fill(42);
const tail = new Uint8Array(5 * 1024 * 1024).fill(15);
const file = new File([prefix, tail], path);

test("an open upload can resume when the old dashboard modules are no longer available", async () => {
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("@noble/hashes/")) {
        throw new Error("The hub has replaced the previous dashboard build.");
      }

      return nextResolve(specifier, context);
    },
  });

  try {
    const { headers } = await Effect.runPromise(uploadPart({ file, path }, prefix.length));
    assert.equal(
      headers.get("Upload-Prefix-SHA256"),
      createHash("sha256").update(prefix).digest("hex"),
    );
  } finally {
    hooks.deregister();
  }
});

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

test("a proxy refusing a file stops the upload, but temporary errors still retry", async () => {
  const refused = (status: number, responseText = "<html>Request rejected</html>") =>
    Effect.runPromise(Effect.flip(uploadRefusal({ status, responseText }, path)));

  const tooLarge = await refused(413);
  assert.equal(mayPass(tooLarge), false);
  assert.equal(
    describeRefusal(tooLarge),
    "recording.bin is too large for this connection to the hub.",
  );
  assert.equal(mayPass(await refused(403)), false);

  for (const status of [408, 429, 500, 502, 503, 504, 599]) {
    assert.equal(mayPass(await refused(status)), true);
  }

  assert.equal((await refused(410, '{"_tag":"LibraryUploadClosed"}'))._tag, "LibraryUploadClosed");
  assert.equal((await refused(507, '{"_tag":"LibraryFull"}'))._tag, "LibraryFull");
});
