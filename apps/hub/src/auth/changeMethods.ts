import { Effect, Option, Result } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { MethodChange } from "@fleetfrog/protocol/dashboard/auth";
import { viewerRole } from "@fleetfrog/protocol/dashboard/rpcs";
import { isSignInOn } from "@fleetfrog/protocol/domain/user";

import { AuditLog } from "../activity/auditLog.ts";
import { isCrossOrigin } from "../http/isCrossOrigin.ts";
import { HubConfig } from "../hubConfig.ts";
import {
  authResponse,
  cookieOptions,
  forbidden,
  refuse,
  sessionResponse,
  signedInResponse,
} from "./authResponse.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { DashboardSessions } from "./dashboardSessions.ts";
import { lockoutReason, noOtherWayIn } from "./lockoutReason.ts";
import { hashPassword } from "./passwords.ts";
import { tailnetAccount } from "./tailnetAccount.ts";
import { UserStore } from "./userStore.ts";

import type {
  CannotChangeOwnRole,
  EmailTaken,
  LastAdmin,
  RoleManagedByGroup,
  UserNotFound,
} from "@fleetfrog/protocol/dashboard/rpcs";
import type { AuthSettings, SignInSwitches, UserId } from "@fleetfrog/protocol/domain/user";

import type { StorageError } from "../persistence/storageFailure.ts";
import type { TailscaleRejected } from "./tailnetAccount.ts";

export const changeMethods = HttpRouter.add(
  "POST",
  "/auth/methods",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* AuthSettingsStore;
    const users = yield* UserStore;
    const sessions = yield* DashboardSessions;
    const config = yield* HubConfig;
    const audit = yield* AuditLog;

    if (isCrossOrigin(request)) {
      return forbidden;
    }

    const viewer = yield* sessions.optionalViewer(request.headers);

    if (Option.isNone(viewer) || viewerRole(viewer.value) !== "admin") {
      return forbidden;
    }

    if (auth.overridden) {
      return refuse("FLEETFROG_AUTH_MODE on the hub keeps sign-in off. Remove it to choose here.");
    }

    const body = yield* HttpServerRequest.schemaBodyJson(MethodChange).pipe(Effect.option);

    if (Option.isNone(body)) {
      return HttpServerResponse.text("Expected a change to how people sign in.", { status: 400 });
    }

    const change = body.value;
    const signedIn = viewer.value._tag === "SignedIn" ? viewer.value : null;

    const stillAuthorised = sessions.viewer(request.headers).pipe(
      Effect.map(
        (current) => current._tag === viewer.value._tag && viewerRole(current) === "admin",
      ),
      Effect.catchTag("NotSignedIn", () => Effect.succeed(false)),
    );

    const current = sessionResponse(signedIn?.userId ?? null);

    const turnOn = Effect.fnUntraced(function* <R>(
      method: keyof SignInSwitches,
      prepare: (
        latest: AuthSettings,
      ) => Effect.Effect<
        UserId | null,
        | TailscaleRejected
        | StorageError
        | EmailTaken
        | LastAdmin
        | RoleManagedByGroup
        | CannotChangeOwnRole
        | UserNotFound,
        R
      >,
    ) {
      const enabled = yield* auth
        .modifyEffect((latest) =>
          Effect.gen(function* () {
            if (!(yield* stillAuthorised)) {
              return yield* Effect.fail(forbidden);
            }

            const userId = yield* prepare(latest);

            if (!isSignInOn(latest)) {
              yield* sessions.endAll;
            }

            if (!latest[method]) {
              const by = signedIn?.userId ?? userId;

              yield* audit.record(
                { _tag: "SignInMethodChanged", method, enabled: true },
                by === null ? null : yield* audit.person(by),
              );
            }

            const started =
              userId === null ? null : { userId, token: yield* sessions.start(userId) };

            return [started, { ...latest, [method]: true }] as const;
          }),
        )
        .pipe(Effect.result);

      if (Result.isFailure(enabled)) {
        return HttpServerResponse.isHttpServerResponse(enabled.failure)
          ? enabled.failure
          : yield* enabled.failure;
      }

      return enabled.success === null ? yield* current : yield* signedInResponse(enabled.success);
    });

    const turnOff = (method: keyof SignInSwitches) =>
      Effect.gen(function* () {
        if (signedIn === null) {
          return refuse(noOtherWayIn);
        }

        const lockout = yield* auth.modifyEffect((latest) =>
          Effect.gen(function* () {
            if (!(yield* stillAuthorised)) {
              return [forbidden, latest] as const;
            }

            const self = yield* users.find(signedIn.userId);

            const reason = lockoutReason(latest, self, method, {
              tailscaleAvailable: config.dashboardSocket !== null,
            });

            if (reason !== null) {
              return [refuse(reason), latest] as const;
            }

            yield* sessions.endOthers(signedIn.sessionHash);

            if (latest[method]) {
              yield* audit.record(
                { _tag: "SignInMethodChanged", method, enabled: false },
                yield* audit.person(signedIn.userId),
              );
            }

            return [null, { ...latest, [method]: false }] as const;
          }),
        );

        if (lockout !== null) {
          return lockout;
        }

        return yield* current;
      });

    switch (change._tag) {
      case "TurnOff": {
        const refusal = yield* auth.modifyEffect((latest) =>
          Effect.gen(function* () {
            if (!(yield* stillAuthorised)) {
              return [forbidden, latest] as const;
            }

            if (yield* auth.requiresSignIn) {
              return [
                refuse("This hub has held private projects or sessions. Keep sign-in on."),
                latest,
              ] as const;
            }

            yield* sessions.endAll;

            if (isSignInOn(latest)) {
              yield* audit.record(
                { _tag: "SignInTurnedOff" },
                signedIn === null ? null : yield* audit.person(signedIn.userId),
              );
            }

            return [
              null,
              { ...latest, passwords: false, provider: false, tailscale: false },
            ] as const;
          }),
        );

        if (refusal !== null) {
          return refusal;
        }

        return yield* HttpServerResponse.expireCookie(
          yield* sessionResponse(null),
          sessions.cookie,
          cookieOptions(request),
        );
      }

      case "EnablePasswords": {
        const passwordHash = yield* hashPassword(change.password);

        return yield* turnOn("passwords", (latest) =>
          Effect.gen(function* () {
            const existing = yield* users.findByEmail(change.email);

            if (Option.isNone(existing)) {
              const user = yield* users.create({
                email: change.email,
                displayName: change.displayName,
                role: "admin",
                passwordHash,
              });

              yield* audit.record(
                {
                  _tag: "AccountCreated",
                  userId: user.id,
                  name: user.displayName,
                  role: user.role,
                },
                yield* audit.person(signedIn?.userId ?? user.id),
              );

              return isSignInOn(latest) ? null : user.id;
            }

            const userId = existing.value.id;

            const fields = yield* users.update({
              userId,
              email: change.email,
              displayName: change.displayName,
              role: "admin",
              actorId: signedIn?.userId ?? null,
            });

            yield* users.setPasswordHash({ userId, passwordHash });
            yield* audit.record(
              {
                _tag: "AccountChanged",
                userId,
                name: change.displayName,
                role: "admin",
                fields: [...fields, "Password"],
              },
              yield* audit.person(signedIn?.userId ?? userId),
            );

            if (signedIn !== null) {
              yield* sessions.endForUser(userId, { except: signedIn.sessionHash });

              return null;
            }

            return userId;
          }),
        );
      }

      case "DisablePasswords":
        return yield* turnOff("passwords");

      case "DisableProvider":
        return yield* turnOff("provider");

      case "EnableTailscale": {
        if (config.dashboardSocket === null) {
          return refuse(
            "Tailscale Serve doesn't front the hub, so it can't tell who's on your tailnet.",
          );
        }

        return yield* turnOn("tailscale", (latest) =>
          Effect.gen(function* () {
            const { user, roleChanged } = yield* tailnetAccount({ admin: true });

            if (roleChanged && isSignInOn(latest)) {
              yield* sessions.endForUser(user.id);
            }

            return user.id;
          }),
        );
      }

      case "DisableTailscale":
        return yield* turnOff("tailscale");

      default: {
        const unknown: never = change;

        return unknown;
      }
    }
  }).pipe(authResponse),
);
