import { createHash, randomBytes } from "node:crypto";

import { Context, DateTime, Duration, Effect, Layer } from "effect";

import { AgentEndpoint } from "@fleetfrog/protocol/dashboard/rpcs";
import { pairingCodeLifetimeMinutes } from "@fleetfrog/protocol/pairing/pairingString";
import { InvalidPairingCode } from "@fleetfrog/protocol/pairing/rpcs";

import { HubConfig } from "../hubConfig.ts";
import { AgentCertificate } from "./agentCertificate.ts";
import { readTailnetAgentUrl } from "./readTailnetAgentUrl.ts";

import type {
  NewMachineSettings,
  PairingOffer,
  TailscaleServeUnavailable,
} from "@fleetfrog/protocol/dashboard/rpcs";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const offerLifetime = Duration.minutes(pairingCodeLifetimeMinutes);

export type PairingTarget = { readonly createdBy: UserId | null } & (
  | { readonly kind: "NewMachine"; readonly settings: NewMachineSettings }
  | { readonly kind: "KnownMachine"; readonly machineId: MachineId }
);

function hashCode(code: string) {
  return createHash("sha256").update(code).digest("hex");
}

export class PairingOffers extends Context.Service<
  PairingOffers,
  {
    readonly prepare: (
      target: PairingTarget,
      hash: string,
    ) => Effect.Effect<
      { readonly pairing: Omit<PairingOffer, "code">; readonly activate: Effect.Effect<void> },
      TailscaleServeUnavailable
    >;
    readonly create: (
      target: PairingTarget,
    ) => Effect.Effect<PairingOffer, TailscaleServeUnavailable>;
    readonly redeem: (code: string) => Effect.Effect<PairingTarget, InvalidPairingCode>;
  }
>()("fleetfrog/PairingOffers") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const config = yield* HubConfig;
      const { tls } = yield* AgentCertificate;

      const offers = new Map<
        string,
        { readonly target: PairingTarget; readonly expiresAt: DateTime.Utc }
      >();

      const endpoint = Effect.gen(function* () {
        if (config.agentUrl !== null) {
          return AgentEndpoint.cases.Url.make({ url: config.agentUrl });
        }

        if (config.tailscaleSocket !== null) {
          const url = yield* readTailnetAgentUrl(config.tailscaleSocket, config.agentPort);

          return AgentEndpoint.cases.Tailnet.make({ url });
        }

        return AgentEndpoint.cases.DashboardHost.make({
          scheme: tls === null ? "ws" : "wss",
          port: config.agentPort,
        });
      });

      const prepare = Effect.fn("PairingOffers.prepare")(function* (
        target: PairingTarget,
        hash: string,
      ) {
        const offerEndpoint: AgentEndpoint = yield* endpoint;
        const now = yield* DateTime.now;
        const expiresAt = DateTime.addDuration(now, offerLifetime);

        const pairing = {
          certificateFingerprint:
            offerEndpoint._tag === "Tailnet" ? null : (tls?.fingerprint ?? null),
          endpoint: offerEndpoint,
          expiresAt,
        };

        const activate = Effect.sync(() => {
          for (const [key, offer] of offers) {
            if (DateTime.isLessThan(offer.expiresAt, now)) {
              offers.delete(key);
            }
          }

          offers.set(hash, { target, expiresAt });
        });

        return { pairing, activate };
      });

      return {
        prepare,
        create: Effect.fn("PairingOffers.create")(function* (target) {
          const code = randomBytes(16).toString("base64url");
          const { pairing, activate } = yield* prepare(target, hashCode(code));
          yield* activate;

          return { ...pairing, code };
        }),
        redeem: Effect.fn("PairingOffers.redeem")((code) =>
          DateTime.now.pipe(
            Effect.flatMap((now) => {
              const hash = hashCode(code);
              const offer = offers.get(hash);

              offers.delete(hash);

              return offer === undefined || DateTime.isLessThan(offer.expiresAt, now)
                ? Effect.fail(new InvalidPairingCode())
                : Effect.succeed(offer.target);
            }),
          ),
        ),
      };
    }),
  );
}
