import { Deferred, Effect, Layer, Redacted } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { makeOwnerClient, OwnerClient, type OwnerConnection } from "#/rpc/OwnerClient.ts";
import { editorHistory } from "#/ui/editorHistory.ts";
import { Denied, InvalidSelection } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  ClientEditor,
  ClientEvents,
  ClientMessage,
  focusClientName,
  focusEditor,
  focusSelection,
  SaveAccess,
  selectToken,
} from "./ClientEditor.ts";

const project = "ef4016e4-e2b6-418c-b7e3-efb815002e58";
const missing = "fd30f838-f7af-4a57-a558-d567d9bd73bc";
const owner = "owner";
const origin = "https://hub.example.test";

const grant = {
  id: "ea5b7090-7f33-4a09-973b-efd68f855c82",
  access: "read",
  revision: 7,
  label: "Workshop",
  projects: [project, missing],
  historyRead: false,
  signedIn: null,
  lastUsedAt: null,
} as const;

const data = {
  directory: { revision: 0, groups: [], appearances: [] },
  projects: [{ projectId: project, name: "Orchard", revision: 1, links: [], references: [] }],
  repositories: [],
  machines: [],
};

const button = (name: string) => HtmlLocator.role("button", { name });
const nameField = HtmlLocator.role("textbox", { name: "Client name" });
const all = HtmlLocator.role("radio", { name: "All projects" });
const selected = HtmlLocator.role("radio", { name: "Selected projects" });
const orchard = HtmlLocator.role("checkbox", { name: /Orchard/ });
const fleet = HtmlLocator.role("checkbox", { name: "Allow repo and machine actions" });
const skills = HtmlLocator.role("checkbox", { name: "Allow editing the skills draft" });
const settings = HtmlLocator.role("checkbox", { name: "Allow changing settings" });
const history = HtmlLocator.role("checkbox", { name: "Allow reading sessions" });
const tokenField = HtmlLocator.role("textbox", { name: "Token" });
const planLimits = Locator.text("your plan limits, credits and spending");

test("a new token needs a name and an explicit selection, and only shows on request", () => {
  const scene = HtmlScene.start(ClientEditor, {
    owner,
    origin,
    task: { _tag: "Connect", id: grant.id },
    data,
  }).expectMount(editorHistory({}));

  const nameError = Locator.text("Enter a name");
  const selectionError = Locator.text("Select at least one project.");
  assert.equal(scene.query(nameError), undefined);
  assert.equal(HtmlLocator.checked(scene.get(all)), true);
  assert(
    scene.query(
      Locator.text(
        "Includes new projects, the whole Library, your skills and instruction files with their unpublished changes,",
      ),
    ),
  );
  scene.click(button("Create token")).resolve(focusClientName, { found: true });
  assert(scene.query(nameError));
  assert.equal(scene.query(selectionError), undefined);
  scene
    .type(nameField, "  Workshop  ")
    .change(selected, { checked: true })
    .click(button("Create token"))
    .resolve(focusSelection, { found: true });

  assert.equal(scene.query(nameError), undefined);
  assert.equal(HtmlLocator.checked(scene.get(selected)), true);
  assert.equal(HtmlLocator.checked(scene.get(all)), false);
  assert.equal(scene.query(history), undefined);
  assert.equal(scene.query(settings), undefined);
  assert.equal(scene.query(fleet), undefined);
  assert(scene.query(Locator.text("It can’t read sessions")));
  assert(scene.query(selectionError));
  scene
    .change(orchard, { checked: true })
    .click(button("Create token"))
    .expectExact(
      SaveAccess.make({
        owner,
        change: Redacted.make({
          _tag: "IssueGrant",
          id: grant.id,
          label: "Workshop",
          access: "read",
          projects: [project],
        }),
      }),
    );
  const value = crypto.randomUUID();
  scene
    .resolve(SaveAccess, ClientMessage.Issued({ token: Redacted.make(value) }))
    .resolve(focusEditor, { found: true });
  assert.equal(scene.query(tokenField), undefined);
  assert(scene.query(Locator.text("You won’t see it again")));
  const address = scene.get(HtmlLocator.role("textbox", { name: "MCP address" }));
  assert.equal(HtmlLocator.value(address), "https://hub.example.test/mcp");
  scene.click(button("Show token")).resolve(selectToken, { found: true });
  assert.equal(HtmlLocator.value(scene.get(tokenField)), value);
  scene.click(button("Hide token"));
  assert.equal(scene.query(tokenField), undefined);
  scene
    .click(button("Done"))
    .emitted(ClientEvents.Closed({ result: { kind: "confirmed", title: "Token created." } }));
});

test("selecting the same projects again lets the client dialog close", () => {
  const scene = HtmlScene.start(ClientEditor, {
    owner,
    origin,
    task: { _tag: "Edit", grant },
    data,
  }).expectMount(editorHistory({}));

  scene.change(orchard, { checked: false });
  assert.equal(scene.query(button("Close")), undefined);
  scene.change(orchard, { checked: true });
  assert(scene.query(button("Close")));
});

test("missing projects stay selected until removed and enabling history uses the displayed revision", () => {
  const task = { _tag: "Edit", grant } as const;

  const unavailable = HtmlLocator.role("checkbox", { name: `Unknown project · ${missing}` });

  const scene = HtmlScene.start(ClientEditor, { owner, origin, task, data }).expectMount(
    editorHistory({}),
  );

  assert.equal(HtmlLocator.checked(scene.get(unavailable)), true);
  scene
    .change(history, { checked: true })
    .change(unavailable, { checked: false })
    .click(button("Save access"))
    .expectExact(
      SaveAccess.make({
        owner,
        change: Redacted.make({
          _tag: "Update",
          label: grant.label,
          id: grant.id,
          revision: 7,
          projects: [project],
          historyRead: true,
        }),
      }),
    )
    .resolve(SaveAccess, ClientMessage.Failed({ reason: "Unavailable" }))
    .emitted(
      ClientEvents.Closed({
        result: {
          kind: "failed",
          title:
            "The hub didn’t confirm the change. Check the client’s access before trying again.",
        },
      }),
    );
});

test("allowing sessions mentions plan limits only when the client can read all projects", () => {
  const refresh = Locator.text("The client can also refresh your plan limits.");

  const scene = HtmlScene.start(ClientEditor, {
    owner,
    origin,
    task: { _tag: "Edit", grant },
    data,
  }).expectMount(editorHistory({}));

  assert.equal(scene.query(planLimits), undefined);
  assert.equal(scene.query(refresh), undefined);
  scene.change(all, { checked: true });
  assert(scene.query(planLimits));
  assert(scene.query(refresh));
});

test("projects whose names look the same are told apart by ID", () => {
  const [orchardProject] = data.projects;
  assert(orchardProject);
  const lookalike = { ...orchardProject, projectId: missing, name: "Orchard " };

  const scene = HtmlScene.start(ClientEditor, {
    owner,
    origin,
    task: { _tag: "Edit", grant },
    data: { ...data, projects: [orchardProject, lookalike] },
  }).expectMount(editorHistory({}));

  assert(scene.query(HtmlLocator.role("checkbox", { name: /ef4016e4/ })));
  assert(scene.query(HtmlLocator.role("checkbox", { name: /fd30f838/ })));
});

test("the owner can undo a removal and narrow a reader while project names are unavailable", () => {
  const scene = HtmlScene.start(ClientEditor, {
    owner,
    origin,
    task: { _tag: "Edit", grant },
    data: null,
  }).expectMount(editorHistory({}));

  const retained = HtmlLocator.role("checkbox", { name: `Unknown project · ${project}` });
  assert(scene.query(Locator.text("Project names are unavailable")));
  scene.change(retained, { checked: false });
  assert.equal(HtmlLocator.checked(scene.get(retained)), false);
  scene
    .change(retained, { checked: true })
    .change(HtmlLocator.role("checkbox", { name: `Unknown project · ${missing}` }), {
      checked: false,
    })
    .click(button("Save access"))
    .expectExact(
      SaveAccess.make({
        owner,
        change: Redacted.make({
          _tag: "Update",
          label: grant.label,
          id: grant.id,
          revision: 7,
          projects: [project],
          historyRead: false,
        }),
      }),
    )
    .resolve(SaveAccess, ClientMessage.Saved())
    .emitted(ClientEvents.Closed({ result: { kind: "confirmed", title: "Access saved." } }));
});

test("a second click while creating cannot issue another token and a lost reply sends the owner back to check", () => {
  const scene = HtmlScene.start(ClientEditor, {
    owner,
    origin,
    task: { _tag: "Connect", id: grant.id },
    data,
  })
    .expectMount(editorHistory({}))
    .type(nameField, "Office")
    .click(button("Create token"))
    .keepPending(SaveAccess)
    .submit(HtmlLocator.role("form"));

  assert(scene.query(Locator.text("Saving access")));
  assert(scene.query(nameField.pipe(Locator.inside(Locator.attr("disabled")))));
  scene
    .expectExact(
      SaveAccess.make({
        owner,
        change: Redacted.make({
          _tag: "IssueGrant",
          id: grant.id,
          label: "Office",
          access: "read",
          projects: "all",
        }),
      }),
    )
    .resolve(SaveAccess, ClientMessage.Failed({ reason: "Unavailable" }))
    .emitted(
      ClientEvents.Closed({
        result: {
          kind: "failed",
          title: `The hub didn’t confirm whether it created this token. If client ID ${grant.id} is in the list, revoke it before trying again.`,
        },
      }),
    );
});

test("changing settings is a separate choice for an all-project token", () => {
  const scene = HtmlScene.start(ClientEditor, {
    owner,
    origin,
    task: { _tag: "Connect", id: grant.id },
    data,
  }).expectMount(editorHistory({}));

  assert.equal(HtmlLocator.checked(scene.get(settings)), false);
  scene
    .type(nameField, "Workshop")
    .change(settings, { checked: true })
    .click(button("Create token"))
    .expectExact(
      SaveAccess.make({
        owner,
        change: Redacted.make({
          _tag: "IssueGrant",
          id: grant.id,
          label: "Workshop",
          access: "read",
          projects: "all",
          settingsWrite: true,
        }),
      }),
    );
});
test("repo and machine access is a separate choice for an all-project token", () => {
  const scene = HtmlScene.start(ClientEditor, {
    owner,
    origin,
    task: { _tag: "Connect", id: grant.id },
    data,
  }).expectMount(editorHistory({}));

  assert.equal(HtmlLocator.checked(scene.get(fleet)), false);
  scene
    .type(nameField, "Workshop")
    .change(fleet, { checked: true })
    .click(button("Create token"))
    .expectExact(
      SaveAccess.make({
        owner,
        change: Redacted.make({
          _tag: "IssueGrant",
          id: grant.id,
          label: "Workshop",
          access: "read",
          projects: "all",
          fleetActions: true,
        }),
      }),
    );
});

test("an all-project client can be allowed to edit the skills draft without an admin", () => {
  const scene = HtmlScene.start(ClientEditor, {
    owner,
    origin,
    task: { _tag: "Edit", grant: { ...grant, projects: "all" } },
    data,
  }).expectMount(editorHistory({}));

  assert.equal(HtmlLocator.checked(scene.get(skills)), false);
  scene
    .change(skills, { checked: true })
    .click(button("Save access"))
    .expectExact(
      SaveAccess.make({
        owner,
        change: Redacted.make({
          _tag: "Update",
          label: grant.label,
          id: grant.id,
          revision: 7,
          projects: "all",
          historyRead: false,
          skillsEdit: true,
        }),
      }),
    )
    .resolve(SaveAccess, ClientMessage.Saved())
    .emitted(ClientEvents.Closed({ result: { kind: "confirmed", title: "Access saved." } }));
});

test("turning off a saved skills permission sends the change", () => {
  const scene = HtmlScene.start(ClientEditor, {
    owner,
    origin,
    task: { _tag: "Edit", grant: { ...grant, projects: "all", skillsEdit: true } },
    data,
  }).expectMount(editorHistory({}));

  assert.equal(HtmlLocator.checked(scene.get(skills)), true);
  scene
    .change(skills, { checked: false })
    .click(button("Save access"))
    .expectExact(
      SaveAccess.make({
        owner,
        change: Redacted.make({
          _tag: "Update",
          label: grant.label,
          id: grant.id,
          revision: 7,
          projects: "all",
          historyRead: false,
          skillsEdit: false,
        }),
      }),
    )
    .resolve(SaveAccess, ClientMessage.Saved())
    .emitted(ClientEvents.Closed({ result: { kind: "confirmed", title: "Access saved." } }));
});

test("limiting a client to selected projects clears its skills permission", () => {
  const scene = HtmlScene.start(ClientEditor, {
    owner,
    origin,
    task: { _tag: "Edit", grant: { ...grant, projects: "all", skillsEdit: true } },
    data,
  }).expectMount(editorHistory({}));

  scene.change(selected, { checked: true });
  assert.equal(scene.query(skills), undefined);
  scene.change(all, { checked: true });
  assert.equal(HtmlLocator.checked(scene.get(skills)), false);
  scene
    .change(selected, { checked: true })
    .change(orchard, { checked: true })
    .click(button("Save access"))
    .expectExact(
      SaveAccess.make({
        owner,
        change: Redacted.make({
          _tag: "Update",
          label: grant.label,
          id: grant.id,
          revision: 7,
          projects: [project],
          historyRead: false,
          skillsEdit: false,
        }),
      }),
    )
    .resolve(SaveAccess, ClientMessage.Saved())
    .emitted(ClientEvents.Closed({ result: { kind: "confirmed", title: "Access saved." } }));
});

test("a new token can't be allowed to edit the skills draft", () => {
  const scene = HtmlScene.start(ClientEditor, {
    owner,
    origin,
    task: { _tag: "Connect", id: grant.id },
    data,
  }).expectMount(editorHistory({}));

  assert(scene.query(fleet));
  assert.equal(scene.query(skills), undefined);
});

test("an editor can change history but cannot appear limited to a selection", () => {
  const editor = { ...grant, projects: "all", access: "edit", historyRead: true } as const;

  const scene = HtmlScene.start(ClientEditor, {
    owner,
    origin,
    task: { _tag: "Edit", grant: editor },
    data: null,
  }).expectMount(editorHistory({}));

  assert.equal(scene.query(selected), undefined);
  assert(scene.query(Locator.text("Can edit all projects, including new ones")));
  assert(
    scene.query(
      Locator.text("FleetFrog deletes them after 30 days. Earlier deletion needs your approval."),
    ),
  );
  scene
    .change(history, { checked: false })
    .click(button("Save access"))
    .expectExact(
      SaveAccess.make({
        owner,
        change: Redacted.make({
          _tag: "Update",
          label: grant.label,
          id: grant.id,
          revision: 7,
          projects: "all",
          historyRead: false,
        }),
      }),
    )
    .resolve(SaveAccess, ClientMessage.Failed({ reason: "Denied" }))
    .emitted(ClientEvents.Denied());
});

test("revocation confirms the specific client and reloads after a conflict", () => {
  const scene = HtmlScene.start(ClientEditor, {
    owner,
    origin,
    task: { _tag: "Revoke", grant },
    data,
  }).expectMount(editorHistory({}));

  assert(scene.query(Locator.text(grant.id)));
  scene
    .click(button("Revoke access"))
    .expectExact(
      SaveAccess.make({
        owner,
        change: Redacted.make({ _tag: "Revoke", id: grant.id, revision: 7 }),
      }),
    )
    .resolve(SaveAccess, ClientMessage.Failed({ reason: "Conflict" }))
    .emitted(
      ClientEvents.Closed({
        result: {
          kind: "failed",
          title: "This client changed elsewhere. Check its access, then try again.",
        },
      }),
    );
});

const clientServices = (request: OwnerConnection["request"]) =>
  Layer.effect(
    OwnerClient,
    makeOwnerClient(() =>
      Effect.succeed({
        request,
        save: () => Effect.die("Unexpected project edit"),
        arrange: () => Effect.die("Unexpected directory change"),
      }),
    ),
  );

test(
  "a project deleted before saving client access is reported as missing",
  testEffect(() =>
    Effect.gen(function* () {
      const services = clientServices(() => Effect.fail(new InvalidSelection()));

      const play = yield* HtmlPlay.make(ClientEditor, {
        owner,
        origin,
        task: { _tag: "Edit", grant: { ...grant, projects: "all" } },
        data,
      }).pipe(Effect.provide(yield* Layer.build(services)));

      yield* play.change(selected, { checked: true });
      yield* play.change(orchard, { checked: true });
      yield* play.click(button("Save access"));
      yield* TestHost.settle;

      assert.match(play.root.emitted, [
        { _tag: "Closed", result: { kind: "failed", title: /project no longer exists/ } },
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "closing the editor leaves the submitted reader request running until the hub replies",
  testEffect(() =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const reply = yield* Deferred.make<never, Denied>();
      const finished = yield* Deferred.make<void>();

      const services = clientServices(() =>
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(reply)),
          Effect.ensuring(Deferred.succeed(finished, undefined)),
        ),
      );

      const context = yield* Layer.build(services);
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(ClientEditor, {
          owner,
          origin,
          task: { _tag: "Connect", id: grant.id },
          data,
        });

        yield* play.type(nameField, "Workshop");
        yield* play.click(button("Create token"));
        assert(yield* Deferred.isDone(started));
      }).pipe(Effect.scoped, Effect.provide(context));

      assert.equal(yield* Deferred.isDone(finished), false);
      yield* Deferred.fail(reply, new Denied());
      yield* Deferred.await(finished);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
