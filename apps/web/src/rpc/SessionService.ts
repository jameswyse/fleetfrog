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
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import { Query } from "effect/ui";

import { LoginFailure, Session } from "@fleetfrog/protocol/dashboard/auth";
import { hubHeader, hubReady } from "@fleetfrog/protocol/dashboard/hubHeader";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { runWrite } from "./runWrite.ts";

import type { MethodChange, SetUpRequest } from "@fleetfrog/protocol/dashboard/auth";
import type { Preferences } from "@fleetfrog/protocol/domain/preferences";
import type { User } from "@fleetfrog/protocol/domain/user";

import type { WriteProblem } from "./lateFailures.ts";

const Owner = Schema.NullOr(Schema.Union([UserId, Schema.Literal("open")]));
const checking = Schema.optionalKey(Schema.Struct({ previous: UserId, expected: Owner }));

const { Open, NotSetUp, SignedOut, SignedIn } = Session.cases;

export const SessionState = Schema.Union([
  Open,
  NotSetUp,
  SignedIn,
  Schema.Struct({ ...SignedOut.fields, sessionEnded: Schema.optionalKey(Schema.Literal(true)) }),
  Schema.TaggedStruct("Loading", { checking }),
  Schema.TaggedStruct("Unreachable", { checking }),
  Schema.TaggedStruct("AccountChanged", { owner: Schema.NullOr(UserId) }),
]);
export type SessionState = typeof SessionState.Type;

export function viewer(state: SessionState) {
  switch (state._tag) {
    case "SignedIn":
      return state.user.id;
    case "Open":
      return "open";
    case "Unreachable":
      return state.checking === undefined ? "unreachable" : null;
    case "Loading":
    case "AccountChanged":
    case "NotSetUp":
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

class SessionFailure extends Schema.TaggedError<
  SessionFailure,
  { readonly brand: unique symbol }
>()("SessionFailure", {
  cause: Schema.optionalKey(Schema.Redacted(Schema.Unknown)),
  reason: Schema.Literals([
    "Unreachable",
    "Rejected",
    "Forbidden",
    "StorageUnavailable",
    "MissingCredentials",
    "PasswordsOff",
    "NoAccount",
    "Unconfirmed",
    "StorageUnconfirmed",
  ]),
}) {}

class SessionConflict extends Schema.TaggedError<
  SessionConflict,
  { readonly brand: unique symbol }
>()("SessionConflict", {
  message: Schema.String,
}) {}

export type SessionError = SessionFailure | SessionConflict | LoginFailure;

const rejected = ({ status }: HttpClientResponse.HttpClientResponse) =>
  new SessionFailure({ reason: status === 403 ? "Forbidden" : "Rejected" });

const isHubAway = (error: unknown) =>
  HttpClientError.isHttpClientError(error) &&
  error.response !== undefined &&
  error.response.status >= 502 &&
  error.response.headers[hubHeader] !== hubReady;

const decode = HttpClientResponse.schemaBodyJson(Schema.toCodecJson(Session));

type Hidden<Account extends { readonly password: string }> = Omit<Account, "password"> & {
  password: Redacted.Redacted;
};

type SessionChange =
  | Exclude<MethodChange, { _tag: "EnablePasswords" }>
  | Hidden<Extract<MethodChange, { _tag: "EnablePasswords" }>>;

function describeProblem(error: { readonly _tag: string }): WriteProblem {
  if (error instanceof SessionConflict) {
    return { _tag: "Refused", reason: error.message };
  }

  return error instanceof SessionFailure &&
    error.reason !== "Unreachable" &&
    error.reason !== "Unconfirmed" &&
    error.reason !== "StorageUnconfirmed"
    ? { _tag: "Refused", reason: null }
    : { _tag: "Unconfirmed" };
}

interface Snapshot {
  readonly session: SessionState;
  readonly profile?: User;
  readonly preferences?: Preferences;
}

function currentSession({ session, profile, preferences }: Snapshot): SessionState {
  if (session._tag === "SignedIn" && (profile || preferences)) {
    return {
      ...session,
      user: profile ?? session.user,
      preferences: preferences ?? session.preferences,
    };
  }

  return session._tag === "Open" && preferences ? { ...session, preferences } : session;
}

const makeSession = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient;
  const state = yield* SubscriptionRef.make<Snapshot>({ session: { _tag: "Loading" } });
  const channel = yield* channelFor("fleetfrog.session");

  const Notice = Schema.Struct({
    owner: Owner,
    source: Schema.Literals(["Refresh", "Submission"]),
  });

  function announce(notice: typeof Notice.Type) {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel messages only reach this origin.
    channel?.postMessage(notice);
  }

  const lock = yield* Semaphore.make(1);

  const transition = (decide: (snapshot: Snapshot) => readonly [boolean, SessionState]) =>
    SubscriptionRef.modify(state, (snapshot) => {
      const [result, session] = decide(snapshot);

      return [result, session === snapshot.session ? snapshot : { session }] as const;
    });

  const set = Effect.fnUntraced(function* (
    session: Session,
    previous: Snapshot,
    source: typeof Notice.Type.source,
  ) {
    const owner =
      session._tag === "SignedIn" ? session.user.id : session._tag === "Open" ? "open" : null;

    const changed = yield* transition(({ session: current, profile, preferences }) => {
      if (current._tag === "AccountChanged") {
        return source === "Submission" &&
          session._tag === "SignedIn" &&
          current.owner === session.user.id
          ? [true, session]
          : [false, current];
      }

      const pending = current._tag === "Loading" || current._tag === "Unreachable";
      const prior = pending ? current.checking?.previous : viewer(current);

      if (source === "Submission") {
        if (pending) {
          return current.checking?.expected === owner && owner !== prior
            ? [true, session]
            : [false, current];
        }

        return viewer(previous.session) === prior ? [owner !== prior, session] : [false, current];
      }

      if (previous.session !== current || (previous.profile !== profile && prior === owner)) {
        return [false, current];
      }

      if (prior && prior !== "open" && session._tag === "SignedIn" && prior !== session.user.id) {
        return [true, { _tag: "AccountChanged" as const, owner: session.user.id }];
      }

      if (
        preferences &&
        previous.preferences !== preferences &&
        prior === owner &&
        (session._tag === "SignedIn" || session._tag === "Open")
      ) {
        return [false, { ...session, preferences }];
      }

      const sessionEnded =
        (prior && prior !== "open") || (current._tag === "SignedOut" && current.sessionEnded);

      return [
        prior !== owner,
        session._tag === "SignedOut" && sessionEnded ? { ...session, sessionEnded } : session,
      ];
    });

    if (changed) {
      announce({ owner, source });
    }
  });

  const refresh = Effect.fn("SessionService.refresh")(function* () {
    const previous = yield* SubscriptionRef.get(state);

    return yield* client.get("/auth/session").pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(decode),
      Effect.timeout("15 seconds"),
      Effect.matchEffect({
        onSuccess: (session) =>
          set(session, previous, "Refresh").pipe(Effect.as({ hubAway: false })),
        onFailure: (error) =>
          SubscriptionRef.update(state, (current) =>
            current === previous && current.session._tag === "Loading"
              ? { session: { ...current.session, _tag: "Unreachable" as const } }
              : current,
          ).pipe(Effect.as({ hubAway: isHubAway(error) })),
      }),
    );
  }, lock.withPermits(1));

  const discover = refresh().pipe(
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      while: () =>
        SubscriptionRef.get(state).pipe(
          Effect.map(({ session }) => session._tag === "Unreachable"),
        ),
    }),
  );

  const scope = yield* Effect.scope;

  if (channel !== null) {
    yield* Stream.fromEventListener<MessageEvent<unknown>>(channel, "message").pipe(
      Stream.runForEach(({ data }) =>
        Effect.gen(function* () {
          if (!Schema.is(Notice)(data)) {
            return;
          }

          const reload = yield* transition(({ session: current }) => {
            if (current._tag === "Loading" || current._tag === "Unreachable") {
              return [
                true,
                current.checking === undefined
                  ? { _tag: "Loading" as const }
                  : {
                      _tag: "Loading" as const,
                      checking: { ...current.checking, expected: data.owner },
                    },
              ];
            }

            if (current._tag === "AccountChanged" && current.owner !== data.owner) {
              return [false, { _tag: "AccountChanged" as const, owner: null }];
            }

            if (current._tag !== "SignedIn" || current.user.id === data.owner) {
              return [false, current];
            }

            if (data.source === "Submission" && data.owner !== "open") {
              return [false, { _tag: "AccountChanged" as const, owner: data.owner }];
            }

            return [
              true,
              {
                _tag: "Loading" as const,
                checking: { previous: current.user.id, expected: data.owner },
              },
            ];
          });

          if (reload) {
            yield* Effect.forkIn(discover, scope);
          }
        }),
      ),
      Effect.forkScoped,
    );
  }

  yield* discover.pipe(Effect.repeat(Schedule.spaced("6 hours")), Effect.forkScoped);

  const write = <A, E extends { readonly _tag: string }>(operation: Effect.Effect<A, E>) =>
    runWrite(scope, operation, describeProblem);

  const post = Effect.fnUntraced(function* (
    path: string,
    body?: MethodChange | SetUpRequest | { email: string; password: string },
  ) {
    const previous = yield* SubscriptionRef.get(state);
    const request = HttpClientRequest.post(path);

    const response = yield* client
      .execute(body === undefined ? request : HttpClientRequest.bodyJsonUnsafe(request, body))
      .pipe(
        Effect.mapError(
          (cause) => new SessionFailure({ reason: "Unreachable", cause: Redacted.make(cause) }),
        ),
      );

    return { response, previous };
  });

  const applySubmission = (
    previous: Snapshot,
    response: HttpClientResponse.HttpClientResponse,
    reason: "Rejected" | "Unconfirmed",
  ) =>
    decode(response).pipe(
      Effect.tapError(refresh),
      Effect.mapError((cause) => new SessionFailure({ reason, cause: Redacted.make(cause) })),
      Effect.flatMap((session) => set(session, previous, "Submission")),
    );

  const signIn = Effect.fn("Session.signIn")(function* (
    email: string,
    password: Redacted.Redacted,
  ) {
    const { response, previous } = yield* post("/auth/login", {
      email,
      password: Redacted.value(password),
    });

    if (response.status >= 200 && response.status < 300) {
      return yield* applySubmission(previous, response, "Rejected");
    }

    if (response.status === 401 || response.status === 429) {
      const failure = yield* HttpClientResponse.schemaBodyJson(LoginFailure)(response).pipe(
        Effect.mapError(
          (cause) => new SessionFailure({ reason: "Rejected", cause: Redacted.make(cause) }),
        ),
      );

      return yield* Effect.fail(failure);
    }

    if (response.status === 503) {
      return yield* new SessionFailure({ reason: "StorageUnavailable" });
    }

    if (response.status === 400) {
      return yield* new SessionFailure({ reason: "MissingCredentials" });
    }

    if (response.status === 409) {
      yield* refresh();

      return yield* new SessionFailure({ reason: "PasswordsOff" });
    }

    return yield* rejected(response);
  }, write);

  const providerError = Effect.fnUntraced(function* (
    response: HttpClientResponse.HttpClientResponse,
  ) {
    if (response.status === 409) {
      const message = yield* response.text.pipe(
        Effect.mapError(
          (cause) => new SessionFailure({ reason: "Unreachable", cause: Redacted.make(cause) }),
        ),
      );

      return yield* new SessionConflict({ message });
    }

    if (response.status === 503) {
      return yield* new SessionFailure({ reason: "StorageUnavailable" });
    }

    return yield* rejected(response);
  });

  const signInWithTailscale = post("/auth/tailscale").pipe(
    Effect.flatMap(({ response, previous }) =>
      response.status >= 200 && response.status < 300
        ? applySubmission(previous, response, "Rejected")
        : providerError(response),
    ),
    write,
  );

  const setUp = Effect.fn("Session.setUp")(function* (request: Hidden<SetUpRequest>) {
    const { response, previous } = yield* post("/auth/set-up", {
      ...request,
      password: Redacted.value(request.password),
    });

    if (response.status >= 200 && response.status < 300) {
      return yield* applySubmission(previous, response, "Rejected");
    }

    if (response.status === 422) {
      return yield* new SessionFailure({ reason: "NoAccount" });
    }

    yield* refresh();

    return yield* providerError(response);
  }, write);

  const changeMethods = Effect.fn("Session.changeMethods")(function* (change: SessionChange) {
    const unconfirmed = (cause: unknown) =>
      new SessionFailure({ reason: "Unconfirmed", cause: Redacted.make(cause) });

    const { response, previous } = yield* post(
      "/auth/methods",
      change._tag === "EnablePasswords"
        ? { ...change, password: Redacted.value(change.password) }
        : change,
    ).pipe(Effect.mapError(unconfirmed));

    if (response.status >= 500) {
      return yield* new SessionFailure({
        reason: response.status === 503 ? "StorageUnconfirmed" : "Unconfirmed",
      });
    }

    if (response.status < 200 || response.status >= 300) {
      return yield* providerError(response);
    }

    return yield* applySubmission(previous, response, "Unconfirmed");
  }, write);

  const signOut = client.post("/auth/logout").pipe(
    Effect.timeout("15 seconds"),
    Effect.flatMap(HttpClientResponse.filterStatus((status) => status === 204)),
    Effect.andThen(
      Effect.sync(() => {
        announce({ owner: null, source: "Submission" });
        window.location.assign("/login");
      }),
    ),
    write,
  );

  return {
    changes: SubscriptionRef.changes(state).pipe(Stream.map(currentSession)),
    current: SubscriptionRef.get(state).pipe(Effect.map(currentSession)),
    refresh,
    signIn,
    signInWithTailscale,
    setUp,
    signOut,
    changeMethods,
    replacePreferences: Effect.fn("Session.replacePreferences")(
      (owner: string, preferences: Preferences) =>
        SubscriptionRef.update(state, (current) => {
          const { session } = current;

          return (session._tag === "SignedIn" || session._tag === "Open") &&
            viewer(session) === owner
            ? { ...current, preferences }
            : current;
        }),
    ),
    replaceUser: Effect.fn("Session.replaceUser")((user: User) =>
      SubscriptionRef.update(state, (current) =>
        current.session._tag === "SignedIn" && current.session.user.id === user.id
          ? { ...current, profile: user }
          : current,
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
