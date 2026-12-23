import { Context, Effect, Layer } from "effect";

import { Email } from "@fleetfrog/protocol/domain/user";

import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { UserStore } from "../auth/userStore.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

export class DemoVisitor extends Context.Service<
  DemoVisitor,
  { readonly userId: UserId; readonly name: string }
>()("fleetfrog/DemoVisitor") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;

      const { id, displayName } = yield* users.create({
        email: Email.make("kit@lilypad.example"),
        displayName: "Kit",
        role: "admin",
        passwordHash: null,
      });

      yield* auth.update((settings) => ({ ...settings, passwords: true, gravatar: false }));

      yield* users.recordSignIn(id);

      return { userId: id, name: displayName };
    }),
  );
}

export const VisitorSignedIn = Layer.effect(DashboardSessions)(
  Effect.gen(function* () {
    const { userId } = yield* DemoVisitor;
    const sessions = yield* DashboardSessions;
    const visitor = { _tag: "SignedIn", userId, role: "admin", sessionHash: "demo" } as const;

    return {
      ...sessions,
      cookie: "fleetfrog_demo_session",
      viewer: Effect.fnUntraced(function* () {
        return yield* Effect.succeed(visitor);
      }),
      optionalViewer: Effect.fnUntraced(function* () {
        return yield* Effect.succeedSome(visitor);
      }),
      connect: Effect.fnUntraced(function* (_visitor, socket) {
        yield* sessions.connect({ _tag: "Anyone" }, socket);
      }),
    };
  }),
);
