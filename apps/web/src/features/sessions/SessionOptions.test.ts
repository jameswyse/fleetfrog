import { type Duration, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { makeOwnerClient, OwnerClient } from "#/rpc/OwnerClient.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { NativeSessionId } from "@fleetfrog/protocol/domain/history";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { SessionOptions } from "./SessionOptions.ts";
import {
  lidSession,
  orchard,
  pumpSession,
  snapshot,
  studio,
  testSessionHub,
  workshop,
} from "./testSessions.ts";

import type { SessionOutline, StartedBy } from "@fleetfrog/protocol/domain/history";
import type { Project, ProjectCommand } from "@fleetfrog/protocol/projects";

const pump = { key: "remote:example.test/pump", label: "example.test/pump" };
const linked = HtmlLocator.role("checkbox", { name: `Link ${pump.label} to this project` });
const button = (name: string) => HtmlLocator.role("button", { name });

const linkElsewhere: Project["links"] = [
  { linkId: workshop, key: pump.key, purpose: "", revision: 1, copies: [] },
];

const folderElsewhere: Project["references"] = [
  {
    linkId: workshop,
    label: "",
    purpose: "",
    revision: 1,
    target: { _tag: "Folder", machineId: studio, path: "/srv" },
  },
];

const openOptions = Effect.fnUntraced(function* ({
  lostAnswers = 0,
  delay = 0,
  startedBy = null,
  recorded,
}: {
  readonly lostAnswers?: number;
  readonly delay?: Duration.Input;
  readonly startedBy?: StartedBy | null;
  readonly recorded?: Pick<SessionOutline["session"], "tool" | "nativeSession">;
}) {
  const commands: Array<ProjectCommand> = [];
  const hub = yield* testSessionHub;
  const { session } = yield* hub.request((client) => client("Outline", { session: lidSession }));

  const context = yield* Layer.build(
    Layer.effect(
      OwnerClient,
      makeOwnerClient(() =>
        Effect.succeed({
          request: hub.request,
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
            }).pipe(Effect.delay(delay)),
        }),
      ),
    ),
  );

  const propsWith = (workshopChanges: Partial<Project>, current: string | null = null) => ({
    owner: "tester",
    purges: 0,
    id: lidSession,
    otherCopies: 0,
    session: { ...session, repository: pump.key, project: current, startedBy, ...recorded },
    snapshot: {
      ...snapshot,
      projects: snapshot.projects.map((project) =>
        project.projectId === workshop ? { ...project, ...workshopChanges } : project,
      ),
      repositories: [pump],
    },
  });

  const play = yield* HtmlPlay.make(SessionOptions, propsWith({})).pipe(Effect.provide(context));

  const changeWorkshop = Effect.fnUntraced(function* (changes: Partial<Project>) {
    play.root.setProps(propsWith(changes));
    yield* TestHost.settle;
  });

  yield* play.click(button("Session options"));

  const refreshInto = Effect.fnUntraced(function* (project: string) {
    play.root.setProps(propsWith({}, project));
    yield* TestHost.settle;
  });

  const moves = () => hub.requests.flatMap(({ tag, payload }) => (tag === "Move" ? [payload] : []));

  return { play, changeWorkshop, refreshInto, commands, moves };
});

const openMove = Effect.fnUntraced(function* (lostAnswers: number = 0, delay: Duration.Input = 0) {
  const opened = yield* openOptions({ lostAnswers, delay });
  yield* opened.play.click(button("Move to a project…"));

  yield* opened.play.change(HtmlLocator.role("combobox", { name: "Project" }), { value: orchard });

  return opened;
});

test(
  "the folder link keeps the session's repository and machine",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openOptions({});
      const link = play.root.get(HtmlLocator.role("link", { name: "Sessions in this folder" }));
      const search = new URL(link.attrs?.href ?? "", "https://example.test").searchParams;

      assert.equal(search.get("folder"), "/srv/orchard");
      assert.equal(search.get("repository"), pump.key);
      assert.equal(search.get("machines"), JSON.stringify([studio]));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "session options show an agent's own session ID, and leave it out when FleetFrog only has a key it made",
  testEffect(() =>
    Effect.gen(function* () {
      const uuid = "0198f2c4-6a1b-4c3d-9e4f-5a6b7c8d9e0f";
      const hash = "5d41402a-bc4b-8a76-b971-9d911017c592";

      const cases = [
        ["claude-code", uuid, uuid],
        ["antigravity", hash, hash],
        ["grok-build", uuid, `agent-${uuid}`],
        ["deepseek", uuid, uuid],
        ["deepseek", hash, null],
        ["kimi-code", uuid, null],
        ["zcode", hash, null],
      ] as const;

      for (const [tool, key, shown] of cases) {
        const nativeSession = NativeSessionId.make(key);
        const { play } = yield* openOptions({ recorded: { tool, nativeSession } });
        const label = Locator.text(`${agentNames[tool]} session ID`);
        yield* play.expect(Locator.text("FleetFrog session ID")).toExist();

        if (shown === null) {
          assert.equal(play.root.query(label), undefined, tool);
          assert.equal(play.root.query(Locator.text(key)), undefined, tool);
        } else {
          yield* play.expect(label).toExist();
          yield* play.expect(Locator.text(shown)).toExist();
        }
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a subagent follows the session that started it, and can only be moved while that one is missing",
  testEffect(() =>
    Effect.gen(function* () {
      const missing = yield* openOptions({
        startedBy: { kind: "subagent", session: null, title: null },
      });

      assert(missing.play.root.query(button("Move to a project…")));

      const held = yield* openOptions({
        startedBy: { kind: "subagent", session: pumpSession, title: "Which pump?" },
      });

      assert(held.play.root.query(button("Delete session…")));
      assert.equal(held.play.root.query(button("Move to a project…")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "moving a session without a project links its repository, and a retry repeats the same command",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, commands, moves } = yield* openMove(1);

      yield* play.click(button("Move session"));
      yield* play.expect(Locator.text("Couldn't confirm the move.")).toExist();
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
  "a move that worked without an answer finishes when the session refreshes",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, refreshInto, commands } = yield* openMove(1);

      yield* play.click(button("Move session"));
      yield* play.expect(button("Try again")).toExist();
      yield* refreshInto(orchard);

      assert.equal(play.root.query(HtmlLocator.role("dialog")), undefined);
      assert.equal(commands.length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a move that worked finishes when the session refreshes before the hub fails to answer",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, refreshInto } = yield* openMove(1, "15 seconds");

      yield* play.click(button("Move session"));
      yield* refreshInto(orchard);
      yield* TestClock.adjust("15 seconds");
      yield* TestHost.settle;

      assert.equal(play.root.query(HtmlLocator.role("dialog")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "trying again only moves the session when another project has linked the repository since",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, changeWorkshop, commands, moves } = yield* openMove(1);

      yield* play.click(button("Move session"));
      yield* changeWorkshop({ links: linkElsewhere });
      yield* play.click(button("Try again"));

      assert.equal(commands.length, 1);
      assert.deepEqual(moves(), [{ session: lidSession, from: null, project: orchard }]);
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

      assert.deepEqual(moves(), [{ session: lidSession, from: null, project: orchard }]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the offer goes when another project links the repository or holds the session's folder",
  testEffect(() =>
    Effect.gen(function* () {
      for (const placed of [{ links: linkElsewhere }, { references: folderElsewhere }]) {
        const { play, changeWorkshop, commands, moves } = yield* openMove();
        yield* play.expect(linked).toExist();

        yield* changeWorkshop(placed);
        yield* play.expect(linked).toBeAbsent();
        yield* play.click(button("Move session"));

        assert.deepEqual(commands, []);
        assert.deepEqual(moves(), [{ session: lidSession, from: null, project: orchard }]);
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
