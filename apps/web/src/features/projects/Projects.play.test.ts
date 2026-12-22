import { Deferred, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { OwnerClient, makeOwnerClient, type OwnerConnection } from "#/rpc/OwnerClient.ts";
import { Conflict, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { Projects } from "./Projects.ts";
import { other, projectId, snapshot } from "./testProjects.ts";

import type { ProjectCommand } from "@fleetfrog/protocol/projects";

import type { Snapshot } from "./directoryModel.ts";

function projectLayer(
  operations: Pick<OwnerConnection, "watch" | "save"> & { arrange?: OwnerConnection["arrange"] },
) {
  return Layer.effect(
    OwnerClient,
    makeOwnerClient(() =>
      Effect.succeed({
        request: () => Effect.die("Unexpected read"),
        arrange: () => Effect.die("Unexpected directory change"),
        ...operations,
      }),
    ),
  );
}

const owner = "tester";

const routed = (history: Router.History) =>
  Router.memory({ routes: AppRoute, history }).pipe(Layer.provideMerge(TestHost.layer()));

const host = routed(Router.memoryHistory("/projects"));

const button = (name: string) => HtmlLocator.role("button", { name });
const title = HtmlLocator.role("textbox", { name: "Title" });

for (const denied of [false, true]) {
  test(
    denied
      ? "returning from sessions hides the draft if the hub refuses access"
      : "returning from sessions restores the selected project and its unfinished reference",
    testEffect(() =>
      Effect.gen(function* () {
        const back = yield* Deferred.make<Snapshot, Denied>();
        let initial = true;

        const services = Layer.mock(OwnerClient, {
          request: () => Effect.never,
          watch: () => {
            const read = initial ? Stream.make(snapshot) : Stream.fromEffect(Deferred.await(back));
            initial = false;

            return read.pipe(Stream.concat(Stream.never));
          },
        });

        const play = yield* HtmlPlay.make(Projects, { owner }).pipe(Effect.provide(services));

        const selected = button("Orchard · " + projectId);
        yield* play.click(selected);
        yield* play.click("Add folder");
        yield* play.type(title, "Climate station");
        yield* play.click("Browse sessions");
        yield* play.expect(title).toBeAbsent();
        yield* play.click(button("Back to project"));
        yield* play.expect(title).toBeAbsent();

        if (denied) {
          yield* Deferred.fail(back, new Denied());
          yield* play.expect(Locator.text("don't have access")).toExist();
          assert.equal(play.root.query(title), undefined);
        } else {
          yield* Deferred.succeed(back, snapshot);
          yield* play.expect(Locator.and(selected, Locator.attr("aria-current", "page"))).toExist();
          assert.equal(HtmlLocator.value(play.root.get(title)), "Climate station");
        }
      }).pipe(Effect.provide(host)),
    ),
  );
}

test(
  "a link to a project opens it, and choosing another project clears the link",
  testEffect(() => {
    const history = Router.memoryHistory(`/projects?project=${projectId}`);

    return Effect.gen(function* () {
      const services = Layer.mock(OwnerClient, {
        request: () => Effect.never,
        watch: () => Stream.make(snapshot).pipe(Stream.concat(Stream.never)),
      });

      const play = yield* HtmlPlay.make(Projects, { owner, project: projectId }).pipe(
        Effect.provide(services),
      );

      assert.equal(play.root.get(button("Orchard · " + projectId)).attrs?.["aria-current"], "page");

      yield* play.click(button("Orchard · " + other));
      yield* TestHost.settle;
      assert.deepEqual(history.entries(), ["/projects"]);
    }).pipe(Effect.provide(routed(history)));
  }),
);

test(
  "group deletion from the keyboard menu keeps the uploaded icon on cancel",
  testEffect(() =>
    Effect.gen(function* () {
      const group = {
        id: projectId,
        revision: 1,
        name: "Garden",
        color: "green",
        icon: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABAAAAA",
      } as const;

      const services = Layer.mock(OwnerClient, {
        watch: () =>
          Stream.make({
            ...snapshot,
            directory: { revision: 1, groups: [group], appearances: [] },
          }).pipe(Stream.concat(Stream.never)),
      });

      const play = yield* HtmlPlay.make(Projects, { owner, groups: true }).pipe(
        Effect.provide(services),
      );

      yield* play.keydown(HtmlLocator.role("button", { name: /^Garden/ }), "F10", { shift: true });
      yield* play.click(button("Delete group"));
      yield* play.click(button("Cancel"));
      assert(play.root.query(Locator.attr("src", group.icon)));
    }).pipe(Effect.provide(host)),
  ),
);

test(
  "a streamed rename keeps the dialog locked until the appearance reply",
  testEffect(() =>
    Effect.gen(function* () {
      const state = yield* SubscriptionRef.make<Snapshot>(snapshot);
      const appearance = yield* Deferred.make<{ revision: number }>();

      const services = projectLayer({
        watch: () => SubscriptionRef.changes(state),
        save: (command) =>
          Effect.gen(function* () {
            const { commandId, projectId: id } = command;
            yield* SubscriptionRef.update(state, (data) => ({
              ...data,
              projects: data.projects.map((p) =>
                p.projectId === id ? { ...p, name: "Garden", revision: 2 } : p,
              ),
            }));

            return { commandId, projectId: id, status: "Saved" as const, revision: 2 };
          }),
        arrange: () => Deferred.await(appearance),
      });

      const play = yield* HtmlPlay.make(Projects, { owner }).pipe(
        Effect.provide(yield* Layer.build(services)),
      );

      yield* play.click(button("Edit project"));
      yield* play.type(HtmlLocator.role("textbox", { name: "Project name" }), "Garden");
      yield* play.click(HtmlLocator.role("button", { name: /Project icon/ }));
      yield* play.click(HtmlLocator.role("radio", { name: "leaf" }));
      yield* play.click(button("Save changes"));
      yield* play.expect(button("Saving…")).toBeDisabled();
      assert(play.root.query(HtmlLocator.role("dialog", { name: "Edit project" })));
      yield* Deferred.succeed(appearance, { revision: 1 });
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      yield* play.expect(HtmlLocator.role("heading", { name: "Garden" })).toBeFocused();
    }).pipe(Effect.provide(host)),
  ),
);

test(
  "expanded copies survive cancelling an edit and visiting another project",
  testEffect(() =>
    Effect.gen(function* () {
      const project = {
        projectId,
        revision: 1,
        name: "Garden",
        references: [],
        links: [
          {
            linkId: projectId,
            key: "remote:example.test/tools",
            revision: 1,
            purpose: "",
            copies: [
              {
                machineId: projectId,
                machine: "Work",
                online: true,
                archived: false,
                path: "/work/tools",
                branch: null,
                worktree: null,
                observedAt: "2026-12-20T00:00:00Z",
              },
            ],
          },
        ],
      };

      const services = Layer.mock(OwnerClient, {
        watch: () =>
          Stream.make({ ...snapshot, projects: [project, ...snapshot.projects.slice(0, 1)] }).pipe(
            Stream.concat(Stream.never),
          ),
      });

      const play = yield* HtmlPlay.make(Projects, { owner }).pipe(Effect.provide(services));

      yield* play.click(button("1 copy of tools"));
      yield* play.click("Add service");
      yield* play.click("Cancel");
      assert(play.root.query(button("Copy path /work/tools")));
      yield* play.click(button("Orchard"));
      yield* play.click(button("Garden"));
      assert(play.root.query(button("Copy path /work/tools")));
    }).pipe(Effect.provide(host)),
  ),
);

test(
  "each rename clears a fresh filter even without a directory change",
  testEffect(() =>
    Effect.gen(function* () {
      const state = yield* SubscriptionRef.make<Snapshot>(snapshot);

      const services = projectLayer({
        watch: () => SubscriptionRef.changes(state),
        save: (command) =>
          Effect.gen(function* () {
            if (command._tag !== "Rename") {
              return yield* Effect.die("Expected a rename");
            }

            const { projectId: id, commandId, name } = command;
            const revision = command.revision + 1;
            yield* SubscriptionRef.update(state, (data) => ({
              ...data,
              projects: data.projects.map((p) =>
                p.projectId === id ? { ...p, name, revision } : p,
              ),
            }));

            return { projectId: id, commandId, revision, status: "Saved" as const };
          }),
      });

      const play = yield* HtmlPlay.make(Projects, { owner }).pipe(
        Effect.provide(yield* Layer.build(services)),
      );

      const filter = HtmlLocator.role("searchbox", { name: "Search projects" });

      for (const name of ["Garden", "Climate"]) {
        yield* play.type(filter, "Orchard");
        yield* play.click(button("Edit project"));
        yield* play.type(HtmlLocator.role("textbox", { name: "Project name" }), name);
        yield* play.click(button("Save changes"));
        assert.equal(HtmlLocator.value(play.root.get(filter)), "");
      }
    }).pipe(Effect.provide(host)),
  ),
);

test(
  "panel actions fold the project list without clearing the search",
  testEffect(() =>
    Effect.gen(function* () {
      const services = Layer.mock(OwnerClient, {
        watch: () => Stream.make(snapshot).pipe(Stream.concat(Stream.never)),
      });

      const play = yield* HtmlPlay.make(Projects, { owner }).pipe(Effect.provide(services));

      const list = button("Project list");
      const search = HtmlLocator.role("searchbox", { name: "Search projects" });
      const collapsed = Locator.and(list, Locator.attr("aria-expanded", "false"));
      yield* play.type(search, "orch");
      yield* play.click("Add folder");
      assert(play.root.query(collapsed));
      yield* play.click(list);
      yield* play.click("Cancel");
      assert(play.root.query(collapsed));
      yield* play.click(list);
      yield* play.click("Manage links");
      assert(play.root.query(collapsed));
      assert.equal(HtmlLocator.value(play.root.get(search)), "orch");
    }).pipe(Effect.provide(host)),
  ),
);
test(
  "a failed appearance save after a rename closes the picker and keeps the chosen icon",
  testEffect(() =>
    Effect.gen(function* () {
      const services = projectLayer({
        watch: () => Stream.make(snapshot).pipe(Stream.concat(Stream.never)),
        save: (command) =>
          Effect.succeed({
            projectId: other,
            commandId: command.commandId,
            revision: 2,
            status: "Saved" as const,
          }),
        arrange: () => Effect.fail(new Conflict()),
      });

      const play = yield* HtmlPlay.make(Projects, { owner }).pipe(
        Effect.provide(yield* Layer.build(services)),
      );

      const icon = HtmlLocator.role("button", { name: /Project icon/ });
      const leaf = HtmlLocator.role("radio", { name: "leaf" });
      yield* play.click("Edit project");
      yield* play.type(HtmlLocator.role("textbox", { name: "Project name" }), "Garden");
      yield* play.click(icon);
      yield* play.click(leaf);
      yield* play.click("Save changes");
      yield* play.expect(Locator.text("Name saved.")).toExist();
      assert(play.root.query(Locator.and(icon, Locator.attr("aria-expanded", "false"))));
      yield* play.click(icon);
      assert(HtmlLocator.checked(play.root.get(leaf)));
    }).pipe(Effect.provide(host)),
  ),
);

test(
  "leaving Projects during a rename still saves the chosen appearance",
  testEffect(() =>
    Effect.gen(function* () {
      const rename = yield* Deferred.make<void>();
      const renamed = yield* Deferred.make<void>();
      const applied = yield* Deferred.make<string | null>();

      const services = projectLayer({
        watch: () => Stream.make(snapshot).pipe(Stream.concat(Stream.never)),
        save: (command) =>
          Effect.gen(function* () {
            assert.equal(command._tag, "Rename");
            yield* Deferred.succeed(rename, undefined);
            yield* Deferred.await(renamed).pipe(
              Effect.onInterrupt(() => Deferred.interrupt(applied)),
            );

            return {
              commandId: command.commandId,
              projectId: command.projectId,
              revision: 2,
              status: "Saved" as const,
            };
          }),
        arrange: (change) =>
          Effect.gen(function* () {
            assert(change._tag === "SetAppearance");
            assert.equal(change.projectId, other);
            yield* Deferred.succeed(applied, change.icon);

            return { revision: 1 };
          }),
      });

      const context = yield* Layer.build(services);
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Projects, { owner });
        yield* play.click("Edit project");
        yield* play.type(HtmlLocator.role("textbox", { name: "Project name" }), "Garden");
        yield* play.click(HtmlLocator.role("button", { name: /Project icon/ }));
        yield* play.click(HtmlLocator.role("radio", { name: "leaf" }));
        yield* play.click("Save changes");
        assert(yield* Deferred.isDone(rename));
      }).pipe(Effect.scoped, Effect.provide(context));
      yield* Deferred.succeed(renamed, undefined);
      assert.equal(yield* Deferred.await(applied), "leaf");
    }).pipe(Effect.provide(host)),
  ),
);

test(
  "retrying a link batch resends the failed command unchanged and continues the batch",
  testEffect(() =>
    Effect.gen(function* () {
      const repositories = ["api", "app", "web"].map((label) => ({
        key: "remote:example.test/" + label,
        label,
      }));

      const sent: Array<typeof ProjectCommand.cases.Link.Type> = [];

      const services = projectLayer({
        watch: () => Stream.make({ ...snapshot, repositories }).pipe(Stream.concat(Stream.never)),
        save: (command) =>
          Effect.gen(function* () {
            assert(command._tag === "Link");
            const { commandId, projectId: id, key } = command;
            assert.equal(id, other);
            sent.push({ ...command });

            if (sent.length === 2) {
              return yield* Effect.fail({ _tag: "ProjectNotVisible" as const, projectId: id });
            }

            if (key === "remote:example.test/web") {
              return yield* Effect.fail(new Conflict());
            }

            return { commandId, projectId: id, revision: 2, status: "Saved" as const };
          }),
      });

      const play = yield* HtmlPlay.make(Projects, { owner }).pipe(
        Effect.provide(yield* Layer.build(services)),
      );

      yield* play.click(button("Link repositories"));

      for (const name of [/api/, /app/, /web/]) {
        yield* play.click(HtmlLocator.role("checkbox", { name }));
      }

      yield* play.click(button("Link repositories"));
      yield* play.expect(Locator.text("project list is catching up")).toExist();
      yield* play.click(button("Retry"));
      yield* play.expect(Locator.text("Some repositories couldn’t be linked")).toExist();
      assert.deepEqual(
        sent.map((link) => link.key),
        [
          "remote:example.test/api",
          "remote:example.test/app",
          "remote:example.test/app",
          "remote:example.test/web",
        ],
      );
      assert.deepEqual(sent[2], sent[1]);
    }).pipe(Effect.provide(host)),
  ),
);
