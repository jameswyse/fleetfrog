import { Duration, Effect, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { LoginFailure, LoginRequest } from "@fleetfrog/protocol/dashboard/auth";

import { isCrossOrigin } from "../http/isCrossOrigin.ts";
import { VisitorAddress } from "../http/visitorAddress.ts";
import { authResponse, forbidden, signedInResponse } from "./authResponse.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { DashboardSessions } from "./dashboardSessions.ts";
import { LoginThrottle } from "./loginThrottle.ts";
import { checkPassword } from "./passwords.ts";
import { UserStore } from "./userStore.ts";

const failureJson = HttpServerResponse.schemaJson(Schema.toCodecJson(LoginFailure));

export const passwordSignIn = HttpRouter.add(
  "POST",
  "/auth/login",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const auth = yield* AuthSettingsStore;
    const users = yield* UserStore;
    const throttle = yield* LoginThrottle;

    if (isCrossOrigin(request)) {
      return forbidden;
    }

    if (!(yield* auth.methods).passwords) {
      return HttpServerResponse.text("Password sign-in is off.", { status: 409 });
    }

    const body = yield* HttpServerRequest.schemaBodyJson(LoginRequest).pipe(Effect.option);

    if (Option.isNone(body)) {
      return HttpServerResponse.text("Expected an email and password.", { status: 400 });
    }

    const { email, password } = body.value;
    const user = yield* users.findByEmail(email);
    const address = yield* VisitorAddress.use((visitor) => visitor.find(request));
    const attempt = { email, address: Option.getOrNull(address) };
    const wait = yield* throttle.reserve(attempt);

    if (Option.isSome(wait)) {
      return yield* failureJson(
        LoginFailure.cases.TooManyAttempts.make({
          retryAfterSeconds: Math.ceil(Duration.toSeconds(wait.value)),
        }),
        { status: 429 },
      );
    }

    const valid = yield* checkPassword({
      password,
      hash: Option.match(user, { onNone: () => null, onSome: (found) => found.passwordHash }),
    });

    if (!valid || Option.isNone(user)) {
      return yield* failureJson(LoginFailure.cases.InvalidCredentials.make({}), { status: 401 });
    }

    const sessions = yield* DashboardSessions;
    yield* throttle.succeeded(attempt);
    const verified = user.value;

    const token = yield* auth.modifyEffect((latest) =>
      Effect.gen(function* () {
        if (!latest.passwords || !(yield* users.passwordIsCurrent(verified))) {
          return [null, latest] as const;
        }

        return [yield* sessions.start(verified.id), latest] as const;
      }),
    );

    if (token === null) {
      return yield* failureJson(LoginFailure.cases.InvalidCredentials.make({}), { status: 401 });
    }

    return yield* signedInResponse({ userId: verified.id, token });
  }).pipe(authResponse),
);
