import { Schema } from "effect";

import { MachineId } from "../domain/machine.ts";

export const browserPairingPath = "/pair/browser";
export const pairingPagePath = "/fleet/connect";

const nonce = Schema.String.check(Schema.isPattern(/^[\w-]{43}$/u));

export const PairingRequest = Schema.Struct({
  name: Schema.String,
  hub: Schema.String,
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
  challenge: nonce,
  state: nonce,
  expires: Schema.Int,
});
export type PairingRequest = typeof PairingRequest.Type;

export const MachineApproval = Schema.Struct({
  code: Schema.RedactedFromValue(Schema.String),
  machineId: MachineId,
  approvedAt: Schema.DateTimeUtcFromString,
});
export type MachineApproval = typeof MachineApproval.Type;

export const PairingOutcome = Schema.TaggedUnion({
  Declined: {},
  Approved: { machineId: MachineId, approvedAt: Schema.DateTimeUtcFromString },
});

export const PairingExchange = Schema.Struct({ code: nonce, verifier: nonce });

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
