import { Effect, Option, Redacted, Schema, Struct, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { InvalidIcon, ProviderRejected } from "@fleetfrog/protocol/dashboard/rpcs";
import { AuthSettings, OidcSettings } from "@fleetfrog/protocol/domain/user";

import { HubConfig } from "../hubConfig.ts";
import { logStorageFailure } from "../persistence/storageFailure.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { fetchProviderIcon, useProviderIcon } from "./fetchProviderIcon.ts";
import { lockoutReason } from "./lockoutReason.ts";
import { OidcSignIn, type ProviderApproval } from "./oidcSignIn.ts";
import { iconType, ProviderIconStore } from "./providerIconStore.ts";
import { sameSecret } from "./sameSecret.ts";
import { UserStore } from "./userStore.ts";

import type { OidcInput, UserId } from "@fleetfrog/protocol/domain/user";

import type { RecordChange } from "../settings/changeSettings.ts";

const sameProvider = Schema.toEquivalence(AuthSettings.fields.oidc);

function changedFields(previous: OidcSettings | null, next: OidcSettings) {
  return Struct.keys(OidcSettings.fields).filter((field) =>
    previous === null
      ? next[field] !== null
      : field === "clientSecret"
        ? !sameSecret(previous.clientSecret, next.clientSecret)
        : previous[field] !== next[field],
  );
}

export const prepareProviderIcon = Effect.gen(function* () {
  const auth = yield* AuthSettingsStore;
  const buttonIcon = yield* ProviderIconStore;

  return Effect.fnUntraced(function* (icon: Uint8Array | null) {
    if (icon !== null) {
      const mediaType = iconType(icon);

      if (!mediaType) {
        return yield* new InvalidIcon();
      }

      return { save: buttonIcon.replace({ data: icon, mediaType, source: "uploaded" }) };
    }

    const replacing = yield* SubscriptionRef.get(buttonIcon.current);

    const { oidc } = yield* auth.current;

    if (!oidc) {
      return { save: buttonIcon.replace(null) };
    }

    const found = yield* fetchProviderIcon(oidc.issuerUrl);

    return {
      save: Effect.gen(function* () {
        if ((yield* auth.current).oidc?.issuerUrl !== oidc.issuerUrl) {
          return;
        }

        yield* buttonIcon.replaceIfCurrent(
          replacing,
          Option.match(found, {
            onNone: () => null,
            onSome: ({ data, mediaType }) => ({ data, mediaType, source: "provider" as const }),
          }),
        );
      }),
    };
  });
});

export const prepareProvider = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const auth = yield* AuthSettingsStore;
  const users = yield* UserStore;
  const config = yield* HubConfig;
  const oidc = yield* OidcSignIn;

  return Effect.fnUntraced(function* <E, R>(
    { credentials, ...input }: OidcInput,
    verify: Effect.Effect<{ readonly userId: UserId; readonly sessionHash: string }, E, R>,
    record: RecordChange<R>,
    approval?: ProviderApproval,
  ) {
    const current = yield* auth.current;

    const merged = { adminGroup: null, ...current.oidc, ...input };

    const client = credentials
      ? { ...credentials, clientSecret: Redacted.value(credentials.clientSecret) }
      : current.oidc;

    if (!client || client.issuerUrl !== merged.issuerUrl || client.clientId !== merged.clientId) {
      return yield* new ProviderRejected({
        message:
          current.oidc === null
            ? "Enter the client secret."
            : "Enter the client secret again, since the issuer URL or client ID changed.",
      });
    }

    const decoded = Schema.decodeUnknownOption(OidcSettings)({
      ...merged,
      clientSecret: client.clientSecret,
    });

    if (Option.isNone(decoded)) {
      return yield* new ProviderRejected({
        message: "Check the OpenID Connect settings and save again.",
      });
    }

    const settings = decoded.value;

    const providerIssuer = yield* oidc
      .discoverIssuer(settings)
      .pipe(Effect.mapError(({ detail }) => new ProviderRejected({ message: detail })));

    return {
      save: Effect.gen(function* () {
        const setup = yield* auth.modifyEffect((latest) =>
          Effect.gen(function* () {
            const viewer = yield* verify;
            const previous = latest.oidc;

            if (latest.provider !== current.provider || !sameProvider(previous, current.oidc)) {
              return yield* new ProviderRejected({
                message:
                  "Someone else changed the OpenID Connect settings while these were checked. Review them and save again.",
              });
            }

            const fields = changedFields(previous, settings);
            const accessChanged = fields.some((field) => field !== "providerName");

            if (latest.provider && accessChanged) {
              const self = yield* users
                .find(viewer.userId)
                .pipe(Effect.catchTag("UserNotFound", Effect.die));

              const reason = lockoutReason(latest, self, "provider", {
                tailscaleAvailable: config.dashboardSocket !== null,
              });

              if (reason !== null) {
                return yield* new ProviderRejected({ message: reason });
              }
            }

            if (!latest.provider || accessChanged) {
              const id = yield* oidc.prepare({
                settings,
                previous,
                enabled: latest.provider,
                fields,
                sessionHash: viewer.sessionHash,
                approval,
              });

              return [id, latest] as const;
            }

            if (fields.length > 0) {
              yield* record({ _tag: "OidcSettingsChanged", fields });
            }

            return [null, { ...latest, oidc: settings, providerIssuer }] as const;
          }),
        );

        if (setup === null) {
          yield* sql.afterCommit(
            useProviderIcon(settings.issuerUrl).pipe(Effect.catch(logStorageFailure)),
          );
        }

        return { setup };
      }),
    };
  });
});
