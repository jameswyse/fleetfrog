import { Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { PasswordAttempt } from "@fleetfrog/protocol/domain/user";

import { isCrossOrigin } from "../http/isCrossOrigin.ts";
import { authResponse, forbidden } from "./authResponse.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { confirmOwner } from "./confirmOwner.ts";
import { DashboardSessions } from "./dashboardSessions.ts";
import { failed, toProvider } from "./oidcRoutes.ts";
import { tailnetIdentity, TailscaleRejected } from "./tailnetIdentity.ts";
import { UserStore } from "./userStore.ts";

import type { UserRecord } from "./userStore.ts";

const LinkRequest = Schema.Struct({ password: Schema.optionalKey(PasswordAttempt) });

const profile = "/account";

const linkRequest = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;

  const viewer = yield* DashboardSessions.use((sessions) =>
    sessions.optionalViewer(request.headers),
  );

  if (isCrossOrigin(request) || Option.isNone(viewer) || viewer.value._tag !== "SignedIn") {
    return null;
  }

  const { userId, sessionHash } = viewer.value;
  const account = yield* UserStore.use((users) => users.find(userId));

  const { password = "" } = yield* HttpServerRequest.schemaBodyUrlParams(LinkRequest).pipe(
    Effect.orElseSucceed(() => ({ password: "" })),
  );

  return { account, sessionHash, password };
});

const saveTailscaleLink = Effect.fnUntraced(function* (confirmed: UserRecord, login: string) {
  const { headers } = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* AuthSettingsStore;
  const sessions = yield* DashboardSessions;
  const users = yield* UserStore;

  return yield* auth.modifyEffect((latest) =>
    Effect.gen(function* () {
      const viewer = yield* sessions.optionalViewer(headers);
      const { tailscaleLogin } = yield* users.find(confirmed.id);

      const passwordChanged =
        confirmed.passwordHash !== null && !(yield* users.passwordIsCurrent(confirmed));

      const unlinked =
        confirmed.tailscaleLogin !== null && tailscaleLogin !== confirmed.tailscaleLogin;

      if (Option.isNone(viewer) || passwordChanged || unlinked) {
        return [yield* failed({ intent: "LinkTailscale", kind: "Expired" }), latest] as const;
      }

      yield* users.linkTailscale({ userId: confirmed.id, login });

      return [HttpServerResponse.redirect(profile), latest] as const;
    }),
  );
});

const linkProvider = HttpRouter.add(
  "POST",
  "/auth/oidc/link",
  Effect.gen(function* () {
    const linking = yield* linkRequest;

    if (linking === null) {
      return forbidden;
    }

    if (!(yield* AuthSettingsStore.use((auth) => auth.methods)).provider) {
      return yield* failed({ intent: "Link", kind: "ProviderOff" });
    }

    const { account, sessionHash, password } = linking;

    return yield* confirmOwner(account, password).pipe(
      Effect.andThen(toProvider({ intent: "Link", sessionHash, redirect: profile })),
      Effect.catchTag(["WrongPassword", "TooManyAttempts", "OwnerUnconfirmed"], ({ _tag }) =>
        failed({ intent: "Link", kind: _tag }),
      ),
    );
  }).pipe(authResponse),
);

const linkTailscale = HttpRouter.add(
  "POST",
  "/auth/tailscale/link",
  Effect.gen(function* () {
    const linking = yield* linkRequest;

    if (linking === null) {
      return forbidden;
    }

    const { account, sessionHash, password } = linking;
    const methods = yield* AuthSettingsStore.use((auth) => auth.methods);

    return yield* Effect.gen(function* () {
      const { login } = yield* tailnetIdentity;

      if (!methods.tailscale) {
        return yield* new TailscaleRejected({ reason: "Off" });
      }

      return yield* confirmOwner(account, password).pipe(
        Effect.andThen(saveTailscaleLink(account, login)),
        Effect.catchTag(
          "OwnerUnconfirmed",
          Effect.fnUntraced(function* (unconfirmed) {
            if (!methods.provider || account.oidc === null) {
              return yield* unconfirmed;
            }

            return yield* toProvider({
              intent: "LinkTailscale",
              sessionHash,
              tailscaleLogin: login,
              redirect: profile,
            });
          }),
        ),
      );
    }).pipe(
      Effect.catchTag("TailscaleRejected", () =>
        failed({ intent: "LinkTailscale", kind: "TailscaleUnavailable" }),
      ),
      Effect.catchTag(
        [
          "WrongPassword",
          "TooManyAttempts",
          "OwnerUnconfirmed",
          "TailscaleLoginTaken",
          "LinkedToAnotherTailscaleLogin",
        ],
        ({ _tag }) => failed({ intent: "LinkTailscale", kind: _tag }),
      ),
    );
  }).pipe(authResponse),
);

export const linkRoutes = Layer.merge(linkProvider, linkTailscale);
