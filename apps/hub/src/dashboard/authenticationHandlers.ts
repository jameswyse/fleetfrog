import { Effect, Option, Redacted, Schema, Stream, Struct, SubscriptionRef } from "effect";

import {
  AuthenticationRpcs,
  InvalidIcon,
  ProviderRejected,
} from "@fleetfrog/protocol/dashboard/rpcs";
import { AuthSettings, OidcSettings } from "@fleetfrog/protocol/domain/user";

import { AuditLog } from "../activity/auditLog.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { confirmSignedInAdmin } from "../auth/confirmSignedInAdmin.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { useProviderIcon } from "../auth/fetchProviderIcon.ts";
import { lockoutReason } from "../auth/lockoutReason.ts";
import { OidcSignIn } from "../auth/oidcSignIn.ts";
import { iconType, ProviderIconStore } from "../auth/providerIconStore.ts";
import { sameSecret } from "../auth/sameSecret.ts";
import { UserStore } from "../auth/userStore.ts";
import { HubConfig } from "../hubConfig.ts";
import { logStorageFailure, rpcStorage } from "../persistence/storageFailure.ts";
import { dashboardActor } from "./dashboardActor.ts";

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

export const AuthenticationHandlers = AuthenticationRpcs.toLayer(
  Effect.gen(function* () {
    const auth = yield* AuthSettingsStore;
    const sessions = yield* DashboardSessions;
    const users = yield* UserStore;
    const config = yield* HubConfig;
    const oidc = yield* OidcSignIn;
    const buttonIcon = yield* ProviderIconStore;

    const audit = yield* AuditLog;

    return {
      WatchAuthSettings: () =>
        Stream.zipLatest(auth.watch, SubscriptionRef.changes(buttonIcon.current)).pipe(
          Stream.map(([settings, icon]) => ({ ...settings, icon })),
        ),
      SetOidcSettings: ({ patch: { credentials, ...input } }, { headers }) =>
        Effect.gen(function* () {
          const current = yield* auth.current;

          const merged = { ...current.oidc, ...input };

          const client = credentials
            ? { ...credentials, clientSecret: Redacted.value(credentials.clientSecret) }
            : current.oidc;

          if (
            !client ||
            client.issuerUrl !== merged.issuerUrl ||
            client.clientId !== merged.clientId
          ) {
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

          const setup = yield* auth.modifyEffect((latest) =>
            Effect.gen(function* () {
              const viewer = yield* confirmSignedInAdmin(sessions, headers);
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
                });

                return [id, latest] as const;
              }

              if (fields.length > 0) {
                yield* audit.record({ _tag: "OidcSettingsChanged", fields }, yield* dashboardActor);
              }

              return [null, { ...latest, oidc: settings, providerIssuer }] as const;
            }),
          );

          if (setup === null) {
            yield* useProviderIcon(settings.issuerUrl).pipe(Effect.catch(logStorageFailure));
          }

          return { setup };
        }).pipe(rpcStorage),
      SetProviderIcon: ({ icon }) =>
        Effect.gen(function* () {
          if (icon === null) {
            const { oidc: saved } = yield* auth.current;

            return yield* saved === null
              ? buttonIcon.replace(null)
              : useProviderIcon(saved.issuerUrl, true);
          }

          const mediaType = iconType(icon);

          if (mediaType === null) {
            return yield* new InvalidIcon();
          }

          return yield* buttonIcon.replace({ data: icon, mediaType, source: "uploaded" });
        }).pipe(rpcStorage),
      SetGravatar: ({ enabled }) =>
        auth.update((latest) => ({ ...latest, gravatar: enabled })).pipe(rpcStorage),
    };
  }),
);
