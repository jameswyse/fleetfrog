import { Deferred, Effect, Layer, Stream } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, HubRequestFailed } from "#/rpc/Hub.ts";
import { SessionService } from "#/rpc/SessionService.ts";
import { admin } from "#/rpc/testDashboard.ts";
import { noticeSaying, playWithToasts } from "#/ui/testToasts.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { draftsOf, keepDraft, newDraftKey } from "../library/editing/drafts.ts";
import { rememberDrafts } from "../library/editing/testDrafts.ts";
import { itemId } from "../library/testLibrary.ts";
import { PreferencesService } from "../preferences/PreferencesService.ts";
import { UserMenu } from "./UserMenu.ts";

const unknownVersion = { version: null, commit: null, newerVersion: null };

const signedIn = {
  _tag: "SignedIn",
  methods: { passwords: true, provider: null, tailscale: null },
  preferences: defaultPreferences,
  repositoryLayout: unsavedRepositoryLayout,
  user: {
    id: "f5e72945-9dfe-4537-9617-cd0af1b41e7c",
    email: "person@example.test",
    displayName: "Person",
    role: "user",
    avatar: { _tag: "None" },
    displayNameFromProvider: false,
    hasPassword: true,
    linkedToProvider: false,
    linkedToTailscale: false,
    createdAt: "2026-01-01T00:00:00Z",
    lastSignedInAt: null,
  },
};

function sessions(logout: () => Effect.Effect<unknown>, read = () => signedIn) {
  const client = HttpClient.make((request, url) => {
    if (url.pathname === "/auth/session") {
      return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(read())));
    }

    assert.equal(request.method, "POST");
    assert.equal(url.pathname, "/auth/logout");

    return logout().pipe(
      Effect.as(HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }))),
    );
  }).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://dashboard.example.test")));

  return SessionService.layer.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)));
}

const currentUser = Effect.gen(function* () {
  const session = yield* SessionService;
  yield* session.changes.pipe(
    Stream.filter((s) => s._tag !== "Loading"),
    Stream.runHead,
  );
  const current = yield* session.current;
  assert(current._tag === "SignedIn");

  return current;
});

test(
  "a session refresh that discovers a different account requires a reload",
  testEffect(() => {
    let current = signedIn;

    return Effect.gen(function* () {
      const session = yield* SessionService;
      yield* currentUser;
      current = { ...signedIn, user: { ...signedIn.user, id: crypto.randomUUID() } };
      yield* session.refresh();
      assert.equal((yield* session.current)._tag, "AccountChanged");
    }).pipe(
      Effect.provide(
        sessions(
          () => Effect.void,
          () => current,
        ),
      ),
    );
  }),
);

test(
  "a 503 on sign-out leaves the current session in place and reports the failure",
  testEffect(() =>
    Effect.gen(function* () {
      const session = yield* SessionService;
      const before = yield* currentUser;

      const failure = yield* Effect.flip(session.signOut);
      assert(failure._tag === "HttpClientError");
      assert.equal(failure.reason._tag, "StatusCodeError");
      assert.deepEqual(yield* session.current, before);
    }).pipe(Effect.provide(sessions(() => Effect.void))),
  ),
);

const menuServices = (session: ReturnType<typeof sessions>) =>
  Layer.mergeAll(
    session,
    Layer.mock(Hub, {}),
    Layer.succeed(PreferencesService, {
      current: Effect.succeed(defaultPreferences),
      changes: Stream.empty,
      loaded: Stream.empty,
      change: () => Effect.void,
    }),
  ).pipe(Layer.provideMerge(TestHost.layer()));

test(
  "an unanswered sign-out can be retried after dismissing the menu",
  testEffect(() => {
    let attempts = 0;

    return Effect.gen(function* () {
      const session = yield* SessionService;
      const before = yield* currentUser;

      const play = yield* playWithToasts((h) =>
        UserMenu(h, {
          props: { ...unknownVersion, user: before.user, colorScheme: "system" },
        }),
      );

      const menu = HtmlLocator.role("button", { name: /Account menu/ });
      const signOut = HtmlLocator.role("button", { name: /sign out|retry sign-out/i });
      yield* play.click(menu);
      yield* play.click(signOut);
      yield* play.click(HtmlLocator.role("button", { name: /Signing out/ }));
      assert.equal(attempts, 1);
      yield* play.click(menu);
      yield* TestClock.adjust("1 minute");
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      const failure = "Couldn't confirm sign-out. Try again.";
      assert(play.root.query(noticeSaying(failure)));
      yield* play.click(menu);
      const inMenu = Locator.text(failure).pipe(Locator.inside(HtmlLocator.role("dialog")));
      assert(play.root.query(inMenu));
      assert(!play.root.query(noticeSaying(failure)));
      yield* play.click(signOut);
      assert.equal(attempts, 2);
      assert(play.root.query(inMenu));
      yield* play.click(menu);
      assert(play.root.query(noticeSaying(failure)));
      yield* play.click(menu);
      assert(play.root.query(inMenu));
      yield* play.click(menu);
      assert(!play.root.query(noticeSaying(failure)));
      assert.deepEqual(yield* session.current, before);
    }).pipe(
      Effect.provide(menuServices(sessions(() => (++attempts === 1 ? Effect.never : Effect.void)))),
    );
  }),
);

test(
  "a theme that fails to save is reported to someone who has closed the menu",
  testEffect(() =>
    Effect.gen(function* () {
      const decision = yield* Deferred.make<never, HubRequestFailed>();
      const menu = HtmlLocator.role("button", { name: "Preferences" });

      const play = yield* playWithToasts((h) =>
        UserMenu(h, { props: { ...unknownVersion, user: null, colorScheme: "system" } }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(Hub, {}),
            Layer.mock(SessionService, {}),
            Layer.mock(PreferencesService, { change: () => Deferred.await(decision) }),
          ).pipe(Layer.provideMerge(TestHost.layer())),
        ),
      );

      yield* play.click(menu);
      yield* play.click(HtmlLocator.role("button", { name: "Dark" }));
      yield* play.click(menu);
      yield* Deferred.fail(decision, new HubRequestFailed({ message: "Check your connection" }));
      yield* play.expect(noticeSaying("Couldn't save your theme")).toExist();
      assert(play.root.query(noticeSaying("Couldn't save your theme")));
    }),
  ),
);

test(
  "admins and hubs without sign-in can check for updates from the menu, and regular users can't",
  testEffect(() =>
    Effect.gen(function* () {
      const current = { colorScheme: "system", version: "1.1.0", commit: null } as const;

      for (const [user, offered] of [
        [null, 1],
        [admin, 1],
        [{ ...admin, role: "user" }, 0],
      ] as const) {
        const play = yield* HtmlPlay.make(UserMenu, { ...current, newerVersion: null, user });
        yield* play.click(HtmlLocator.role("button"));
        const check = HtmlLocator.role("button", { name: "Check for updates" });
        assert.equal(play.root.all(check).length, offered);
      }
    }).pipe(
      Effect.provide([
        TestHost.layer(),
        Layer.mock(Hub, {}),
        Layer.mock(SessionService, {}),
        Layer.mock(PreferencesService, {}),
      ]),
    ),
  ),
);

const button = (name: string) => HtmlLocator.role("button", { name });
const countDrafts = (owner: string) => draftsOf(owner).length;
const someoneElse = "another-account";

const writeDraft = (owner: string, item: number) => {
  const key = newDraftKey({ owner, item: itemId(item), path: "report.md" });

  keepDraft(key, {
    text: "Not saved yet\n",
    form: { marked: false, newline: "\n" },
    sha256: "0",
  });

  return key;
};

const askToSignOut = Effect.gen(function* () {
  const { user } = yield* currentUser;

  const play = yield* playWithToasts((h) =>
    UserMenu(h, { props: { ...unknownVersion, user, colorScheme: "system" } }),
  );

  yield* play.click(HtmlLocator.role("button", { name: /Account menu/ }));
  yield* play.click(button("Sign out"));

  return play;
});

for (const { answer, atSignOut, afterwards } of [
  { answer: "Keep and sign out", atSignOut: 2, afterwards: 2 },
  { answer: "Discard and sign out", atSignOut: 0, afterwards: 0 },
  { answer: "Stay signed in", atSignOut: null, afterwards: 2 },
]) {
  test(
    `signing out with unsaved drafts asks first, and "${answer}" does what it says`,
    testEffect(() => {
      let draftsAtSignOut: number | null = null;

      return Effect.gen(function* () {
        const kept = yield* rememberDrafts;
        const { id } = signedIn.user;
        writeDraft(id, 1);
        writeDraft(id, 2);
        writeDraft(someoneElse, 1);

        const play = yield* askToSignOut;
        yield* play.expect(Locator.text("You have 2 unsaved Library drafts.")).toExist();
        assert.equal(draftsAtSignOut, null);

        yield* play.click(button(answer));
        yield* TestHost.settle;
        assert.equal(draftsAtSignOut, atSignOut);
        assert.equal(countDrafts(id), afterwards);
        assert.equal(countDrafts(someoneElse), 1);
        assert.equal(kept.size, afterwards + 1);
      }).pipe(
        Effect.provide(
          menuServices(
            sessions(() =>
              Effect.sync(() => {
                draftsAtSignOut = countDrafts(signedIn.user.id);
              }),
            ),
          ),
        ),
      );
    }),
  );
}

test(
  "another account's drafts don't hold up signing out",
  testEffect(() => {
    let signOuts = 0;

    return Effect.gen(function* () {
      yield* rememberDrafts;
      writeDraft(someoneElse, 1);
      yield* askToSignOut;
      yield* TestHost.settle;
      assert.equal(signOuts, 1);
      assert.equal(countDrafts(someoneElse), 1);
    }).pipe(Effect.provide(menuServices(sessions(() => Effect.sync(() => signOuts++)))));
  }),
);

test(
  "drafts that can't be discarded don't sign out until the person says so",
  testEffect(() => {
    let signOuts = 0;

    return Effect.gen(function* () {
      const kept = yield* rememberDrafts;
      writeDraft(signedIn.user.id, 1);
      const play = yield* askToSignOut;

      kept.delete = () => {
        throw new Error("The storage is read-only.");
      };

      yield* play.click(button("Discard and sign out"));
      yield* TestHost.settle;
      assert.equal(signOuts, 0);
      yield* play.expect(Locator.text("Couldn't discard your draft.")).toExist();
      yield* play.click(button("Sign out anyway"));
      yield* TestHost.settle;
      assert.equal(signOuts, 1);
    }).pipe(Effect.provide(menuServices(sessions(() => Effect.sync(() => signOuts++)))));
  }),
);

test(
  "a draft added after the question opened isn't discarded unseen",
  testEffect(() => {
    let signOuts = 0;

    return Effect.gen(function* () {
      yield* rememberDrafts;
      const { id } = signedIn.user;
      writeDraft(id, 1);
      const play = yield* askToSignOut;
      yield* play.expect(Locator.text("You have an unsaved Library draft.")).toExist();
      writeDraft(id, 2);

      yield* play.click(button("Discard and sign out"));
      yield* play.expect(Locator.text("You have 2 unsaved Library drafts.")).toExist();
      assert.equal(countDrafts(id), 2);
      assert.equal(signOuts, 0);

      yield* play.click(button("Discard and sign out"));
      yield* TestHost.settle;
      assert.equal(countDrafts(id), 0);
      assert.equal(signOuts, 1);
    }).pipe(Effect.provide(menuServices(sessions(() => Effect.sync(() => signOuts++)))));
  }),
);

test(
  "retrying a failed discard removes the remaining draft before signing out",
  testEffect(() => {
    let signOuts = 0;

    return Effect.gen(function* () {
      const kept = yield* rememberDrafts;
      writeDraft(signedIn.user.id, 1);
      const play = yield* askToSignOut;
      const write = kept.set.bind(kept);

      kept.set = () => {
        throw new Error("The storage is read-only.");
      };

      yield* play.click(button("Discard and sign out"));
      yield* play.expect(Locator.text("Couldn't discard your draft.")).toExist();
      assert.equal(signOuts, 0);
      kept.set = write;
      yield* play.click(button("Try again"));
      yield* TestHost.settle;
      assert.equal(signOuts, 1);
      assert.equal(kept.size, 0);
    }).pipe(Effect.provide(menuServices(sessions(() => Effect.sync(() => signOuts++)))));
  }),
);

for (const change of ["replaced", "edited"]) {
  test(
    `a draft ${change} while the question is open needs a fresh answer`,
    testEffect(() => {
      let signOuts = 0;

      return Effect.gen(function* () {
        const kept = yield* rememberDrafts;
        const { id } = signedIn.user;
        const editor = writeDraft(id, 1);
        const play = yield* askToSignOut;
        const question = Locator.text("You have an unsaved Library draft.");
        yield* play.expect(question).toExist();
        const [original] = draftsOf(id);
        assert(original);

        if (change === "replaced") {
          kept.delete(original.key);
          writeDraft(id, 2);
        } else {
          keepDraft(editor, {
            text: "A later edit",
            form: { marked: false, newline: "\n" },
            sha256: "0",
          });
        }

        const current = draftsOf(id);
        yield* play.click(button("Discard and sign out"));
        yield* TestHost.settle;
        assert.equal(signOuts, 0);
        assert.deepEqual(draftsOf(id), current);
        yield* play.expect(question).toExist();

        yield* play.click(button("Discard and sign out"));
        yield* TestHost.settle;
        assert.equal(signOuts, 1);
        assert.equal(countDrafts(id), 0);
      }).pipe(Effect.provide(menuServices(sessions(() => Effect.sync(() => signOuts++)))));
    }),
  );
}

test(
  "a write between checking a draft and discarding it survives and needs confirmation",
  testEffect(() => {
    let signOuts = 0;

    return Effect.gen(function* () {
      const kept = yield* rememberDrafts;
      const { id } = signedIn.user;
      const key = newDraftKey({ owner: id, item: itemId(1), path: "report.md" });

      const write = (text: string) =>
        keepDraft(key, { text, form: { marked: false, newline: "\n" }, sha256: "0" });

      write("First");
      const play = yield* askToSignOut;
      const set = kept.set.bind(kept);

      kept.set = (draft, value) => {
        kept.set = set;
        write("Later");

        return set(draft, value);
      };

      yield* play.click(button("Discard and sign out"));
      yield* TestHost.settle;
      assert.equal(signOuts, 0);
      assert.equal(kept.size, 1);
      assert(draftsOf(id)[0]?.value.includes("Later"));
      yield* play.expect(Locator.text("You have an unsaved Library draft.")).toExist();
    }).pipe(Effect.provide(menuServices(sessions(() => Effect.sync(() => signOuts++)))));
  }),
);
