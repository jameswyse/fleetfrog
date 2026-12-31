import { spawnSync } from "node:child_process";
import { generateKeyPairSync, verify } from "node:crypto";
import { existsSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assert, test } from "ubqtest";

const script = fileURLToPath(
  new URL("../../../scripts/release/sign-checksums.mjs", import.meta.url),
);

const checksums = "abc123  fleetfrog-linux-x86_64\n";

function newKey(type: "ml-dsa-65" | "ml-dsa-87" = "ml-dsa-87") {
  return generateKeyPairSync(type, {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

function signRelease({ publicKey, secret }: { publicKey: string; secret: string }) {
  using folder = mkdtempDisposableSync(path.join(tmpdir(), "fleetfrog-signing-"));
  const checksumsFile = path.join(folder.path, "SHA256SUMS");
  const publicKeyFile = path.join(folder.path, "key.pem");
  const signatureFile = path.join(folder.path, "SHA256SUMS.ml-dsa-87.sig");

  writeFileSync(checksumsFile, checksums);
  writeFileSync(publicKeyFile, publicKey);

  const { status, stderr } = spawnSync(process.execPath, [script, checksumsFile, publicKeyFile], {
    encoding: "utf8",
    env: { RELEASE_ML_DSA_KEY: secret },
  });

  return {
    status,
    stderr,
    signature: existsSync(signatureFile) ? readFileSync(signatureFile) : null,
  };
}

test("a release is signed with the key agents carry", () => {
  const { publicKey, privateKey } = newKey();
  const { status, signature } = signRelease({ publicKey, secret: privateKey });

  assert.equal(status, 0);
  assert(signature);
  assert(verify(null, Buffer.from(checksums), publicKey, signature));
});

test("a release goes out with one signature until agents carry a key", () => {
  const { status, signature } = signRelease({ publicKey: "", secret: "" });

  assert.equal(status, 0);
  assert.equal(signature, null);
});

const { publicKey } = newKey();

for (const [problem, keys, message] of [
  ["a missing secret", { publicKey, secret: "" }, /secret is empty/],
  ["another key's secret", { publicKey, secret: newKey().privateKey }, /doesn't match/],
  [
    "a weaker key",
    { publicKey: newKey("ml-dsa-65").publicKey, secret: "" },
    /doesn't hold an ML-DSA-87 key/,
  ],
] as const) {
  test(`${problem} stops the release`, () => {
    const { status, stderr, signature } = signRelease(keys);

    assert.equal(status, 1);
    assert.match(stderr, message);
    assert.equal(signature, null);
  });
}
