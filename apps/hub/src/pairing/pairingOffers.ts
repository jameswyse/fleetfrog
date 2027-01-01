import { createHash, randomBytes } from "node:crypto";

import { Context, DateTime, Duration, Effect, Layer, Redacted } from "effect";

import { AgentEndpoint, MachineAlreadyApproved } from "@fleetfrog/protocol/dashboard/rpcs";
import { pairingCodeLifetimeMinutes } from "@fleetfrog/protocol/pairing/pairingString";
import { InvalidPairingCode } from "@fleetfrog/protocol/pairing/rpcs";

import { sameSecret } from "../auth/sameSecret.ts";
import { tokenChallenge } from "../client/oauth/cliMachine.ts";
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
import type { MachineApproval, PairingExchange } from "@fleetfrog/protocol/pairing/browserPairing";

const offerLifetime = Duration.minutes(pairingCodeLifetimeMinutes);
const approvalLifetime = Duration.minutes(1);

export type PairingTarget = { readonly createdBy: UserId | null } & (
  | {
      readonly kind: "NewMachine";
      readonly settings: NewMachineSettings;
      readonly machineId?: MachineId;
    }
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
    readonly approve: (
      target: PairingTarget & { readonly machineId: MachineId },
      challenge: string,
      platform?: typeof PairingExchange.Type.platform,
    ) => Effect.Effect<MachineApproval, TailscaleServeUnavailable | MachineAlreadyApproved>;
    readonly exchange: (
      exchange: typeof PairingExchange.Type,
    ) => Effect.Effect<PairingOffer, TailscaleServeUnavailable | InvalidPairingCode>;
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

      const approvals = new Map<
        string,
        {
          readonly target: PairingTarget;
          readonly platform: typeof PairingExchange.Type.platform;
          readonly codeHash: string | null;
          readonly codeExpiresAt: DateTime.Utc;
          readonly forgetAt: DateTime.Utc;
        }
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

        const pinned = offerEndpoint._tag === "Tailnet" ? null : tls;

        const pairing = {
          certificateFingerprint: pinned?.ecdsa.fingerprint ?? null,
          ...(pinned && { postQuantumFingerprint: pinned.mlDsa.fingerprint }),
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

      const create = Effect.fn("PairingOffers.create")(function* (target: PairingTarget) {
        const code = randomBytes(16).toString("base64url");
        const { pairing, activate } = yield* prepare(target, hashCode(code));
        yield* activate;

        return { ...pairing, code };
      });

      return {
        prepare,
        create,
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
        approve: Effect.fn("PairingOffers.approve")(function* (target, challenge, platform) {
          yield* endpoint;
          const now = yield* DateTime.now;

          for (const [key, { forgetAt }] of approvals) {
            if (DateTime.isLessThan(forgetAt, now)) {
              approvals.delete(key);
            }
          }

          if (approvals.has(challenge)) {
            return yield* new MachineAlreadyApproved();
          }

          const code = randomBytes(32).toString("base64url");

          approvals.set(challenge, {
            target,
            platform,
            codeHash: hashCode(code),
            codeExpiresAt: DateTime.addDuration(now, approvalLifetime),
            forgetAt: DateTime.addDuration(now, offerLifetime),
          });

          return { code: Redacted.make(code), machineId: target.machineId, approvedAt: now };
        }),
        exchange: Effect.fn("PairingOffers.exchange")(function* ({ code, verifier, platform }) {
          const now = yield* DateTime.now;
          const challenge = tokenChallenge(verifier);
          const approval = approvals.get(challenge);

          if (
            approval === undefined ||
            approval.platform !== platform ||
            approval.codeHash === null ||
            !sameSecret(approval.codeHash, hashCode(code)) ||
            DateTime.isLessThan(approval.codeExpiresAt, now)
          ) {
            return yield* new InvalidPairingCode();
          }

          approvals.set(challenge, { ...approval, codeHash: null });

          return yield* create(approval.target);
        }),
      };
    }),
  );
}
