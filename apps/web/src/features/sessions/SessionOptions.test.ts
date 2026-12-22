import { Effect, Layer } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { makeOwnerClient, OwnerClient } from "#/rpc/OwnerClient.ts";
import { ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { SessionOptions } from "./SessionOptions.ts";
import { lidSession, orchard, snapshot, testSessionHub, workshop } from "./testSessions.ts";

import type { Project, ProjectCommand } from "@fleetfrog/protocol/projects";

const pump = { key: "remote:example.test/pump", label: "example.test/pump" };
const linked = HtmlLocator.role("checkbox", { name: `Link ${pump.label} to this project` });
const button = (name: string) => HtmlLocator.role("button", { name });

const openMove = Effect.fnUntraced(function* (
  projects: ReadonlyArray<Project> = snapshot.projects,
  lostAnswers = 0,
) {
  const commands: Array<ProjectCommand> = [];
  const hub = yield* testSessionHub;
  const { session } = yield* hub.request((client) => client("Outline", { session: lidSession }));

  const context = yield* Layer.build(
    Layer.effect(
      OwnerClient,
      makeOwnerClient(() =>
        Effect.succeed({
          request: hub.request,
          watch: () => assert.fail("Unexpected watch"),
          arrange: () => assert.fail("Unexpected directory change"),
          save: (command) =>
            Effect.suspend(() => {
              commands.push(command);

              return commands.length <= lostAnswers
                ? Effect.fail(new ProjectsUnavailable())
                : Effect.succeed({
                    commandId: command.commandId,
                    projectId: command.projectId,
                    revision: 2,
                    status: "Saved" as const,
                  });
            }),
        }),
      ),
    ),
  );

  const play = yield* HtmlPlay.make(SessionOptions, {
    owner: "tester",
    id: lidSession,
    session: { ...session, repository: pump.key },
    snapshot: { ...snapshot, projects, repositories: [pump] },
  }).pipe(Effect.provide(context));

  yield* play.click(button("Session options"));
  yield* play.click(button("Move to a project…"));

  yield* play.change(HtmlLocator.role("combobox", { name: "Project" }), { value: orchard });

  return { play, commands, moves: () => hub.requests.filter(({ tag }) => tag === "Move") };
});

test(
  "moving a session without a project links its repository, and a retry repeats the same command",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, commands, moves } = yield* openMove(snapshot.projects, 1);

      yield* play.click(button("Move session"));
      yield* play.expect(Locator.text("The hub didn’t confirm the move.")).toExist();
      yield* play.click(button("Try again"));
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();

      const [first, second] = commands;
      assert(first?._tag === "Link");
      assert.equal(first.projectId, orchard);
      assert.equal(first.key, pump.key);
      assert.deepEqual(second, first);
      assert.deepEqual(moves(), []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session can move on its own",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, commands, moves } = yield* openMove();

      yield* play.change(linked, { checked: false });
      yield* play.click(button("Move session"));
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();

      assert.deepEqual(commands, []);

      assert.deepEqual(
        moves().map(({ payload }) => payload),
        [{ session: lidSession, from: null, project: orchard }],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a repository that another project links isn't offered",
  testEffect(() =>
    Effect.gen(function* () {
      const link = { linkId: workshop, key: pump.key, purpose: "", revision: 1, copies: [] };

      const { play } = yield* openMove(
        snapshot.projects.map((project) =>
          project.projectId === workshop ? { ...project, links: [link] } : project,
        ),
      );

      assert.equal(play.root.query(linked), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
