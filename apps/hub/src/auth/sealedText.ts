import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { Option } from "effect";

const algorithm = "aes-256-gcm";
const ivBytes = 12;
const tagBytes = 16;

export function sealedText() {
  const key = randomBytes(32);

  return {
    seal: (text: string) => {
      const iv = randomBytes(ivBytes);
      const cipher = createCipheriv(algorithm, key, iv, { authTagLength: tagBytes });
      const sealed = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);

      return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url");
    },
    open: Option.liftThrowable((sealed: string) => {
      const bytes = Buffer.from(sealed, "base64url");
      const iv = bytes.subarray(0, ivBytes);
      const decipher = createDecipheriv(algorithm, key, iv, { authTagLength: tagBytes });
      decipher.setAuthTag(bytes.subarray(ivBytes, ivBytes + tagBytes));

      return Buffer.concat([
        decipher.update(bytes.subarray(ivBytes + tagBytes)),
        decipher.final(),
      ]).toString("utf8");
    }),
  };
}
