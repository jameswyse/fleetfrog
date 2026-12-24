import { createHash, randomBytes } from "node:crypto";

import { Option } from "effect";
import { Headers } from "effect/http";

const bearerPrefix = "Bearer ";

export function hashAgentToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function issueAgentToken() {
  const token = `fft_${randomBytes(32).toString("base64url")}`;

  return { token, tokenHash: hashAgentToken(token) };
}

export function sentTokenHash(headers: Headers.Headers): Option.Option<string> {
  return Headers.get(headers, "authorization").pipe(
    Option.filter((value) => value.startsWith(bearerPrefix)),
    Option.map((value) => hashAgentToken(value.slice(bearerPrefix.length))),
  );
}
