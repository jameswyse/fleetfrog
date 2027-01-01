import { Schema } from "effect";

import { MachineId } from "../domain/machine.ts";
import { plainText } from "../domain/plainText.ts";

export const browserPairingPath = "/pair/browser";
export const pairingPagePath = "/fleet/connect";

const nonce = Schema.String.check(Schema.isPattern(/^[\w-]{43}$/u));

export const PairingRequest = Schema.Struct({
  name: Schema.String.check(plainText, Schema.isMaxLength(64)),
  hub: Schema.String,
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
  challenge: nonce,
  state: nonce,
  expires: Schema.Int,
  platform: Schema.optionalKey(Schema.String),
});
export type PairingRequest = typeof PairingRequest.Type;

const requestLifetime = 10 * 60 * 1000;

export function hasExpired({ expires }: Pick<PairingRequest, "expires">, now: number) {
  return now >= expires || expires - now > requestLifetime;
}

export const MachineApproval = Schema.Struct({
  code: Schema.RedactedFromValue(Schema.String),
  machineId: MachineId,
  approvedAt: Schema.DateTimeUtcFromString,
});
export type MachineApproval = typeof MachineApproval.Type;

export const PairingExchange = Schema.Struct({
  code: nonce,
  verifier: nonce,
  platform: Schema.optionalKey(Schema.Literal("mac-app")),
});

export type PairingAnswer = { readonly code: string } | { readonly error: "access_denied" };

export function pairingCallback(
  { port, state }: Pick<PairingRequest, "port" | "state">,
  hub: string,
  answer: PairingAnswer,
) {
  const url = new URL("http://127.0.0.1/fleetfrog/callback");

  url.port = String(port);
  url.search = String(new URLSearchParams({ ...answer, state, iss: hub }));

  return url.href;
}
