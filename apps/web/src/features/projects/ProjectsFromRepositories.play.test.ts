import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { OwnerClient, makeOwnerClient, type OwnerConnection } from "#/rpc/OwnerClient.ts";
import { ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { testSessionHub } from "../sessions/testSessions.ts";
import { ProjectsFromRepositories } from "./ProjectsFromRepositories.ts";
import { other, snapshot } from "./testProjects.ts";

import type { ProjectCommand } from "@fleetfrog/protocol/projects";

const garden = "f036d74d-1111-4101-9980-137910dc4934";
const repository = (label: string) => ({ key: `remote:example.test/${label}`, label });

const longLabel = "group/".repeat(20) + "kettle";

const saved = {
  ...snapshot,
  directory: {
    ...snapshot.directory,
    groups: [{ id: garden, name: "Garden", color: null, icon: null }],
  },
  projects: snapshot.projects.map((project) => ({
    ...project,
    links:
      project.projectId === other
        ? [
            {
              linkId: garden,
              key: "remote:example.test/linked",
              purpose: "",
              revision: 1,
              copies: [],
            },
          ]
        : [],
  })),
  repositories: ["lamp", "linked", "pond", "pump", longLabel].map(repository),
};

const Message = UiSchema.TaggedEnum({ Closed: { created: Schema.Boolean } });

const Page = Html.component({
  name: "TestProjectsFromRepositories",
  props: Schema.Struct({ groupId: Schema.NullOr(Schema.String) }),
  model: Schema.NullOr(Schema.Boolean),
  message: Message,
}).make({
  init: () => null,
  update: { Closed: (_$, { created }) => created },
  view: (h, created) =>
    created === null
      ? ProjectsFromRepositories(h, {
          props: { owner: "tester", snapshot: saved, groupId: h.props.groupId },
          onEmit: {
            Created: () => Message.Closed({ created: true }),
            Saving: () => undefined,
            Refused: () => undefined,
            Cancelled: () => undefined,
          },
        })
      : h.p(created ? "Created" : "Cancelled"),
});

const openPage = Effect.fnUntraced(function* (
  groupId: string | null,
  refuse: (command: ProjectCommand, attempts: number) => boolean = () => false,
) {
  const commands: Array<ProjectCommand> = [];
  const grouped: Array<unknown> = [];

  const { request } = yield* testSessionHub;

  const connection: OwnerConnection = {
    request,
    watch: () => assert.fail("Unexpected watch"),
    arrange: (change) =>
      Effect.sync(() => {
        grouped.push(change);

        return { revision: 1 };
      }),
    save: (command) =>
      Effect.suspend(() => {
        commands.push(command);

        return refuse(command, commands.length)
          ? Effect.fail(new ProjectsUnavailable())
          : Effect.succeed({
              commandId: command.commandId,
              projectId: command.projectId,
              revision: 1,
              status: "Saved" as const,
            });
      }),
  };

  const context = yield* Layer.build(
    Layer.effect(
      OwnerClient,
      makeOwnerClient(() => Effect.succeed(connection)),
    ),
  );

  const play = yield* HtmlPlay.make(Page, { groupId }).pipe(Effect.provide(context));

  return { play, commands, grouped };
});

const checkbox = (name: RegExp) => HtmlLocator.role("checkbox", { name });
const button = (name: string) => HtmlLocator.role("button", { name });

test(
  "each repository chosen becomes its own project in the chosen group",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, commands, grouped } = yield* openPage(garden);

      assert.match(
        play.root.all(HtmlLocator.role("listitem")).map((item) => Locator.textOf(item)),
        [
          /^pump1 session/,
          /^pond12 sessions/,
          /^lampNo sessions to add$/,
          /kettleNo sessions to add$/,
        ],
      );

      yield* play.click(checkbox(/pond/));
      yield* play.click(checkbox(/lamp/));
      yield* play.click(button("Create 2 projects"));
      yield* play.expect(Locator.text("Created")).toExist();

      const [pond, , lamp] = commands;
      assert(pond && lamp);

      assert.match(commands, [
        { _tag: "Create", name: "pond" },
        { _tag: "Link", projectId: pond.projectId, key: "remote:example.test/pond" },
        { _tag: "Create", name: "lamp" },
        { _tag: "Link", projectId: lamp.projectId, key: "remote:example.test/lamp" },
      ]);

      assert.match(grouped, [
        { _tag: "SetAppearance", projectId: pond.projectId, groupId: garden },
        { _tag: "SetAppearance", projectId: lamp.projectId, groupId: garden },
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "trying again after a failure sends the same project instead of a second one",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, commands } = yield* openPage(null, (_command, attempts) => attempts === 2);
      yield* play.click(checkbox(/pond/));
      yield* play.click(button("Create project"));
      yield* play
        .expect(
          Locator.text(
            "The hub didn’t confirm every project. Trying again won’t create any twice.",
          ),
        )
        .toExist();
      assert.equal(play.root.get(checkbox(/pond/)).attrs?.disabled, "");
      assert.equal(play.root.get(HtmlLocator.role("combobox")).attrs?.disabled, "");
      yield* play.click(button("Try again"));
      yield* play.expect(Locator.text("Created")).toExist();
      assert.deepEqual(commands.slice(2), commands.slice(0, 2));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a repository with a very long name still becomes a project",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, commands } = yield* openPage(null);
      yield* play.click(checkbox(/kettle/));
      yield* play.click(button("Create project"));
      yield* play.expect(Locator.text("Created")).toExist();
      assert.match(commands[0], { _tag: "Create", name: longLabel.slice(-100) });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "submitting without a choice asks for one",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, commands } = yield* openPage(null);
      yield* play.click(button("Create project"));
      yield* play.expect(Locator.text("Choose at least one repository.")).toExist();
      assert.equal(commands.length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
