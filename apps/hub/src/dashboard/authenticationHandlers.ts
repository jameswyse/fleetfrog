import { timingSafeEqual } from "node:crypto";

import { Effect, Option, Schema, Stream, SubscriptionRef } from "effect";

import {
  AuthenticationRpcs,
  CurrentViewer,
  Forbidden,
  InvalidIcon,
  ProviderRejected,
  viewerRole,
} from "@fleetfrog/protocol/dashboard/rpcs";
import { OidcField } from "@fleetfrog/protocol/domain/hubEvent";
import { AuthSettings } from "@fleetfrog/protocol/domain/user";

import { AuditLog } from "../activity/auditLog.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { fetchProviderIcon } from "../auth/fetchProviderIcon.ts";
import { lockoutReason } from "../auth/lockoutReason.ts";
import { callbackUrl, OidcSignIn } from "../auth/oidcSignIn.ts";
import { iconType, ProviderIconStore } from "../auth/providerIconStore.ts";
import { UserStore } from "../auth/userStore.ts";
import { HubConfig } from "../hubConfig.ts";
import { logStorageFailure, rpcStorage } from "../persistence/storageFailure.ts";
import { dashboardActor } from "./dashboardActor.ts";

import type { OidcSettings } from "@fleetfrog/protocol/domain/user";

const sameProvider = Schema.toEquivalence(AuthSettings.fields.oidc);

function sameSecret(previous: string, next: string) {
  const saved = Buffer.from(previous);
  const submitted = Buffer.from(next);

  return saved.length === submitted.length && timingSafeEqual(saved, submitted);
}

function changedFields(previous: OidcSettings | null, next: OidcSettings) {
  return OidcField.literals.filter((field) =>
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

    const useProviderIcon = Effect.fnUntraced(function* (issuerUrl: string) {
      const replacing = yield* SubscriptionRef.get(buttonIcon.current);
      const found = yield* fetchProviderIcon(issuerUrl);
      const saved = yield* auth.current;

      if (saved.oidc?.issuerUrl !== issuerUrl) {
        return;
      }

      yield* buttonIcon.replaceIfCurrent(
        replacing,
        Option.match(found, {
          onNone: () => null,
          onSome: ({ data, mediaType }) => ({ data, mediaType, source: "provider" as const }),
        }),
      );
    });

    return {
      WatchAuthSettings: () =>
        Stream.zipLatest(auth.watch, SubscriptionRef.changes(buttonIcon.current)).pipe(
          Stream.map(([settings, icon]) => ({ ...settings, icon })),
        ),
      SetOidcSettings: ({ settings: input }, { headers }) =>
        Effect.gen(function* () {
          const actor = yield* CurrentViewer;
          const current = yield* auth.current;

          const saved =
            current.oidc?.issuerUrl === input.issuerUrl && current.oidc.clientId === input.clientId
              ? current.oidc.clientSecret
              : null;

          const clientSecret = input.clientSecret ?? saved;

          if (clientSecret === null) {
            return yield* new ProviderRejected({
              message:
                current.oidc === null
                  ? "Enter the client secret."
                  : "Enter the client secret again, since the issuer URL or client ID changed.",
            });
          }

          const settings = { ...input, clientSecret };

          yield* oidc
            .check(settings)
            .pipe(Effect.mapError(({ detail }) => new ProviderRejected({ message: detail })));

          const turnedOff = yield* auth.modifyEffect((latest) =>
            Effect.gen(function* () {
              const viewer = yield* sessions.viewer(headers, "write");

              if (viewer._tag !== actor._tag || viewerRole(viewer) !== "admin") {
                return yield* new Forbidden();
              }

              const previous = latest.oidc;

              if (input.clientSecret === null && !sameProvider(previous, current.oidc)) {
                return yield* new ProviderRejected({
                  message:
                    "Someone else changed the OpenID Connect settings while these were checked. Review them and save again.",
                });
              }

              const disable =
                viewer._tag === "SignedIn" &&
                latest.provider &&
                (previous?.issuerUrl !== settings.issuerUrl ||
                  previous.clientId !== settings.clientId ||
                  !sameSecret(previous.clientSecret, settings.clientSecret) ||
                  callbackUrl(previous).href !== callbackUrl(settings).href ||
                  previous.requiredGroup !== settings.requiredGroup ||
                  previous.adminGroup !== settings.adminGroup);

              if (disable) {
                const self = yield* users
                  .find(viewer.userId)
                  .pipe(Effect.catchTag("UserNotFound", Effect.die));

                const reason = lockoutReason(latest, self, "provider", {
                  tailscaleAvailable: config.dashboardSocket !== null,
                });

                if (reason !== null) {
                  return yield* new ProviderRejected({ message: reason });
                }

                yield* sessions.endOthers(viewer.sessionHash);
              }

              const by = yield* dashboardActor;
              const fields = changedFields(previous, settings);

              if (fields.length > 0) {
                yield* audit.record({ _tag: "OidcSettingsChanged", fields }, by);
              }

              if (disable) {
                yield* audit.record(
                  { _tag: "SignInMethodChanged", method: "provider", enabled: false },
                  by,
                );
              }

              return [
                disable,
                { ...latest, oidc: settings, provider: latest.provider && !disable },
              ] as const;
            }),
          );

          if ((yield* SubscriptionRef.get(buttonIcon.current))?.source !== "uploaded") {
            yield* useProviderIcon(settings.issuerUrl).pipe(Effect.catch(logStorageFailure));
          }

          return { turnedOff };
        }).pipe(rpcStorage),
      SetProviderIcon: ({ icon }) =>
        Effect.gen(function* () {
          if (icon === null) {
            const { oidc: saved } = yield* auth.current;

            return yield* saved === null
              ? buttonIcon.replace(null)
              : useProviderIcon(saved.issuerUrl);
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
