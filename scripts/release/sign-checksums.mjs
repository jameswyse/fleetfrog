import { createPublicKey, sign, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [checksumsFile, publicKeyFile] = process.argv.slice(2);
const privateKey = process.env.RELEASE_ML_DSA_KEY;

function stop(problem) {
  console.error(`::error::${problem}`);
  process.exit(1);
}

if (checksumsFile === undefined || publicKeyFile === undefined) {
  stop("Usage: node scripts/release/sign-checksums.mjs <SHA256SUMS> <public key>");
}

const publicKey = readFileSync(publicKeyFile, "utf8");

if (publicKey === "") {
  console.log(
    "Agents don't carry an ML-DSA-87 key yet, so this release has no signature from one.",
  );
  process.exit(0);
}

if (createPublicKey(publicKey).asymmetricKeyType !== "ml-dsa-87") {
  stop(`${publicKeyFile} doesn't hold an ML-DSA-87 key.`);
}

if (!privateKey) {
  stop("The RELEASE_ML_DSA_KEY secret is empty.");
}

const checksums = readFileSync(checksumsFile);
const signature = sign(null, checksums, privateKey);

if (!verify(null, checksums, publicKey, signature)) {
  stop(`The RELEASE_ML_DSA_KEY secret doesn't match ${publicKeyFile}, the key agents carry.`);
}

writeFileSync(`${checksumsFile}.ml-dsa-87.sig`, signature);
