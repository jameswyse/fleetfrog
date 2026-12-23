import { Effect, Option, Struct } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { SetUpRequest } from "@fleetfrog/protocol/dashboard/auth";

import { AuditLog } from "../activity/auditLog.ts";
import { isCrossOrigin } from "../http/isCrossOrigin.ts";
import { authResponse, forbidden, refuse, signedInResponse } from "./authResponse.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { DashboardSessions } from "./dashboardSessions.ts";
import { hashPassword } from "./passwords.ts";
import { saveAdmin } from "./saveAdmin.ts";
import { acceptsSetUpCode } from "./setUpCode.ts";

const wrongCode = refuse(
  "That code is wrong, already used or more than an hour old. To get another, run fleetfrog-hub set-up-code in the hub's container. If nobody has set up this hub yet, you can restart it and copy the last code in its log.",
);

export const setUp = HttpRouter.add(
  "POST",
  "/auth/set-up",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* AuthSettingsStore;
    const sessions = yield* DashboardSessions;
    const audit = yield* AuditLog;

    if (isCrossOrigin(request) || auth.overridden) {
      return forbidden;
    }

    const body = yield* HttpServerRequest.schemaBodyJson(SetUpRequest).pipe(Effect.option);

    if (Option.isNone(body)) {
      return HttpServerResponse.text("Expected a set-up code and an account.", { status: 400 });
    }

    const { code, password, ...account } = body.value;

    if (!(yield* acceptsSetUpCode(yield* auth.current, code))) {
      return wrongCode;
    }

    const passwordHash = yield* hashPassword(password);

    const session = yield* auth.modifyEffect((latest) =>
      Effect.gen(function* () {
        if (!(yield* acceptsSetUpCode(latest, code))) {
          return [null, latest] as const;
        }

        const userId = yield* saveAdmin({ ...account, passwordHash }, null);

        if (!latest.passwords) {
          yield* audit.record(
            { _tag: "SignInMethodChanged", method: "passwords", enabled: true },
            yield* audit.person(userId),
          );
        }

        return [
          { userId, token: yield* sessions.start(userId) },
          { ...Struct.omit(latest, ["setUpCode"]), passwords: true },
        ] as const;
      }),
    );

    return session === null ? wrongCode : yield* signedInResponse(session);
  }).pipe(authResponse),
);
