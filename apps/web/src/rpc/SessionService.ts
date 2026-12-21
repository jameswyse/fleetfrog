import {
  Context,
  Effect,
  Layer,
  Redacted,
  Schedule,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { Query } from "effect/ui";

import { LoginFailure, Session } from "@fleetfrog/protocol/dashboard/auth";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { storageUnavailable } from "./dashboardClient.ts";

import type { MethodChange } from "@fleetfrog/protocol/dashboard/auth";
import type { User } from "@fleetfrog/protocol/domain/user";

export const SessionState = Schema.Union([
  Session,
  Schema.TaggedStruct("Loading", {}),
  Schema.TaggedStruct("Unreachable", {}),
  Schema.TaggedStruct("AccountChanged", {}),
]);
export type SessionState = typeof SessionState.Type;

export function viewer(state: SessionState) {
  switch (state._tag) {
    case "SignedIn":
      return state.user.id;
    case "Open":
      return "open";
    case "Unreachable":
      return "unreachable";
    case "Loading":
    case "AccountChanged":
    case "SignedOut":
      return null;

    default: {
      const _exhaustive: never = state;

      return _exhaustive;
    }
  }
}

export const channelFor = Effect.fn("channelFor")(function* (name: string) {
  if (!("BroadcastChannel" in globalThis)) {
    return null;
  }

  return yield* Effect.acquireRelease(
    Effect.sync(() => new BroadcastChannel(name)),
    (channel) => Effect.sync(() => channel.close()),
  );
});

const unreachable = "Can't reach the hub. Check that it's running, then try again.";
const rejected = "The hub didn't sign you in. Try again.";
const decode = HttpClientResponse.schemaBodyJson(Schema.toCodecJson(Session));

type SessionChange =
  | Exclude<MethodChange, { _tag: "EnablePasswords" }>
  | (Omit<Extract<MethodChange, { _tag: "EnablePasswords" }>, "password"> & {
      password: Redacted.Redacted;
    });

const makeSession = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient;
  const state = yield* SubscriptionRef.make<SessionState>({ _tag: "Loading" });
  const channel = yield* channelFor("fleetfrog.session");

  function announce(owner: UserId | null) {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel messages only reach this origin.
    channel?.postMessage(owner);
  }

  const lock = yield* Semaphore.make(1);

  const set = (session: Session) =>
    SubscriptionRef.update(state, (current) =>
      current._tag === "AccountChanged" ? current : session,
    );

  const refresh = client.get("/auth/session").pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(decode),
    Effect.matchEffect({
      onSuccess: (session) =>
        Effect.gen(function* () {
          yield* set(session);
          announce(session._tag === "SignedIn" ? session.user.id : null);
        }),
      onFailure: () =>
        SubscriptionRef.update(state, (current) =>
          current._tag === "Loading" ? { _tag: "Unreachable" as const } : current,
        ),
    }),
    lock.withPermits(1),
  );

  if (channel !== null) {
    yield* Stream.fromEventListener<MessageEvent<unknown>>(channel, "message").pipe(
      Stream.runForEach(({ data }) =>
        SubscriptionRef.update(state, (current) =>
          Schema.is(Schema.NullOr(UserId))(data) &&
          current._tag === "SignedIn" &&
          current.user.id !== data
            ? { _tag: "AccountChanged" as const }
            : current,
        ),
      ),
      Effect.forkScoped,
    );
  }

  const renewal = Schedule.forever.pipe(
    Schedule.addDelay(() =>
      SubscriptionRef.get(state).pipe(
        Effect.map((current) => (current._tag === "Unreachable" ? "2 seconds" : "6 hours")),
      ),
    ),
  );

  yield* refresh.pipe(Effect.repeat(renewal), Effect.forkScoped);

  const post = (path: string, body?: MethodChange | { email: string; password: string }) => {
    const request = HttpClientRequest.post(path);

    return client
      .execute(body === undefined ? request : HttpClientRequest.bodyJsonUnsafe(request, body))
      .pipe(Effect.mapError(() => unreachable));
  };

  const signedIn = (response: HttpClientResponse.HttpClientResponse) => {
    announce(null);

    return decode(response).pipe(
      Effect.mapError(() => rejected),
      Effect.flatMap(set),
    );
  };

  const signIn = Effect.fn("Session.signIn")(function* (
    email: string,
    password: Redacted.Redacted,
  ) {
    const response = yield* post("/auth/login", { email, password: Redacted.value(password) });

    if (response.status >= 200 && response.status < 300) {
      return yield* signedIn(response);
    }

    if (response.status === 401 || response.status === 429) {
      const failure = yield* HttpClientResponse.schemaBodyJson(LoginFailure)(response).pipe(
        Effect.mapError(() => rejected),
      );

      if (failure._tag === "InvalidCredentials") {
        return yield* Effect.fail("That email and password don't match an account.");
      }

      const seconds = failure.retryAfterSeconds;

      return yield* Effect.fail(
        seconds < 90
          ? `Too many attempts. Try again in ${seconds} seconds.`
          : `Too many attempts. Try again in ${Math.ceil(seconds / 60)} minutes.`,
      );
    }

    if (response.status === 503) {
      return yield* Effect.fail(storageUnavailable);
    }

    if (response.status === 400) {
      return yield* Effect.fail("Enter your email address and password.");
    }

    if (response.status === 409) {
      yield* refresh;

      return yield* Effect.fail("Password sign-in is off. Reload the page.");
    }

    return yield* Effect.fail(rejected);
  });

  const providerError = (response: HttpClientResponse.HttpClientResponse, message: string) =>
    response.status === 409
      ? response.text.pipe(
          Effect.mapError(() => unreachable),
          Effect.flatMap(Effect.fail),
        )
      : Effect.fail(response.status === 503 ? storageUnavailable : message);

  const signInWithTailscale = post("/auth/tailscale").pipe(
    Effect.flatMap((response) =>
      response.status >= 200 && response.status < 300
        ? signedIn(response)
        : providerError(response, rejected),
    ),
  );

  const changeMethods = Effect.fn("Session.changeMethods")(function* (change: SessionChange) {
    const check = "Reload and check the sign-in methods before you try again.";
    const unconfirmed = "The hub didn't confirm the change. " + check;

    const response = yield* post(
      "/auth/methods",
      change._tag === "EnablePasswords"
        ? { ...change, password: Redacted.value(change.password) }
        : change,
    ).pipe(Effect.mapError(() => unconfirmed));

    if (response.status >= 500) {
      return yield* Effect.fail(
        response.status === 503 ? "The hub couldn't access its data. " + check : unconfirmed,
      );
    }

    if (response.status < 200 || response.status >= 300) {
      return yield* providerError(response, "The hub didn't accept that change. Try again.");
    }

    return yield* decode(response).pipe(
      Effect.mapError(() => unconfirmed),
      Effect.flatMap(set),
    );
  });

  const signOut = client.post("/auth/logout").pipe(
    Effect.timeout("15 seconds"),
    Effect.flatMap(HttpClientResponse.filterStatus((status) => status === 204)),
    Effect.andThen(
      Effect.sync(() => {
        announce(null);
        window.location.assign("/login");
      }),
    ),
  );

  return {
    changes: SubscriptionRef.changes(state),
    current: SubscriptionRef.get(state),
    refresh,
    signIn,
    signInWithTailscale,
    signOut,
    changeMethods,
    replaceUser: Effect.fn("Session.replaceUser")((user: User) =>
      SubscriptionRef.update(state, (current) =>
        current._tag === "SignedIn" && current.user.id === user.id ? { ...current, user } : current,
      ),
    ),
  };
});

export class SessionService extends Context.Service<
  SessionService,
  Effect.Success<typeof makeSession>
>()("web/SessionService") {
  static readonly layer = Layer.effect(this, makeSession);
}
export class CurrentSession extends Query.StreamService<CurrentSession>()("web/CurrentSession", {
  args: {},
  success: SessionState,
}) {
  static readonly layer = this.toLayer(Effect.map(SessionService, (s) => () => s.changes));
}
