import { Effect, Option, Result } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { MethodChange } from "@fleetfrog/protocol/dashboard/auth";

import { AuditLog } from "../activity/auditLog.ts";
import { isCrossOrigin } from "../http/isCrossOrigin.ts";
import { HubConfig } from "../hubConfig.ts";
import {
  authResponse,
  forbidden,
  refuse,
  sessionResponse,
  signedInResponse,
} from "./authResponse.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { DashboardSessions } from "./dashboardSessions.ts";
import { lockoutReason } from "./lockoutReason.ts";
import { hashPassword } from "./passwords.ts";
import { saveAdmin } from "./saveAdmin.ts";
import { tailnetAccount } from "./tailnetAccount.ts";
import { UserStore } from "./userStore.ts";

import type {
  CannotChangeOwnRole,
  EmailTaken,
  LastAdmin,
  RoleManagedByGroup,
  UserNotFound,
} from "@fleetfrog/protocol/dashboard/rpcs";
import type { SignInSwitches, UserId } from "@fleetfrog/protocol/domain/user";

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

    if (
      Option.isNone(viewer) ||
      viewer.value._tag !== "SignedIn" ||
      viewer.value.role !== "admin"
    ) {
      return forbidden;
    }

    const signedIn = viewer.value;

    const body = yield* HttpServerRequest.schemaBodyJson(MethodChange).pipe(Effect.option);

    if (Option.isNone(body)) {
      return HttpServerResponse.text("Expected a change to how people sign in.", { status: 400 });
    }

    const change = body.value;

    const stillAuthorised = sessions.viewer(request.headers).pipe(
      Effect.map((current) => current._tag === "SignedIn" && current.role === "admin"),
      Effect.catchTag("NotSignedIn", () => Effect.succeed(false)),
    );

    const current = sessionResponse(signedIn.userId);

    const turnOn = Effect.fnUntraced(function* <R>(
      method: keyof SignInSwitches,
      prepare: Effect.Effect<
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

            const userId = yield* prepare;

            if (!latest[method]) {
              yield* audit.record(
                { _tag: "SignInMethodChanged", method, enabled: true },
                yield* audit.person(signedIn.userId),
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
      case "EnablePasswords": {
        const { password, ...account } = change;
        const passwordHash = yield* hashPassword(password);

        return yield* turnOn(
          "passwords",
          saveAdmin({ ...account, passwordHash }, signedIn).pipe(Effect.as(null)),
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

        return yield* turnOn(
          "tailscale",
          Effect.gen(function* () {
            const { user, roleChanged } = yield* tailnetAccount({ admin: true });

            if (roleChanged) {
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
