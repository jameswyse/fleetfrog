import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const key = randomBytes(32);

export const sign = (address: string) =>
  createHmac("sha256", key).update(address).digest("base64url");

export function isSigned(address: string, signature: string) {
  const expected = Buffer.from(sign(address));
  const actual = Buffer.from(signature);

  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
