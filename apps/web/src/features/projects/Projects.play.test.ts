import { Deferred, Effect, Layer, Ref, Schema, Stream, SubscriptionRef } from "effect";
import { Reactivity } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, TestMediaQueries } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { LiveFleet, LiveRuns, MachineIcons } from "#/rpc/Hub.ts";
import { OwnerClient, makeOwnerClient, type OwnerConnection } from "#/rpc/OwnerClient.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { projectConnection, testProjectHub } from "#/rpc/testProjectHub.ts";
import { Conflict, Denied, ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { UsageRead } from "@fleetfrog/protocol/domain/usage";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { testPreferences } from "../fleet/testFleet.ts";
import { FileUpload } from "../library/adding/FileUpload.ts";
import { ChosenGroup } from "../overview/overviewSections.ts";
import { phoneWidth } from "../overview/phoneDetails.ts";
import { CurrentLayout, RepositoryLayoutService } from "../repositories/RepositoryLayoutService.ts";
import {
  orchard as orchardId,
  sessionHubWithLibrary,
  testSessionHub,
  workshop as workshopId,
} from "../sessions/testSessions.ts";
import { usageCosting } from "../usage/testUsage.ts";
import { OpenProjectList } from "./OpenProjectList.ts";
import { Projects } from "./Projects.ts";
import { type ProjectRoute, ProjectsRoute } from "./projectSelection.ts";
import { other, projectId, snapshot, testProblem } from "./testProjects.ts";

import type { Hub } from "#/rpc/Hub.ts";
import type { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { ProjectCommand } from "@fleetfrog/protocol/projects";

import type { Snapshot } from "./directoryModel.ts";

type ProjectHub = Effect.Success<ReturnType<typeof testProjectHub>>;

function connectedTo(hub: ProjectHub, operations: Partial<OwnerConnection> = {}) {
  return Layer.merge(
    hub.layer,
    Layer.effect(
      OwnerClient,
      makeOwnerClient(() =>
        Effect.succeed({
          request: () => Effect.never,
          save: () => Effect.die("Unexpected project change"),
          arrange: () => Effect.die("Unexpected directory change"),
          ...operations,
        }),
      ),
    ),
  );
}

function projectLayer({
  watch,
  ...operations
}: { readonly watch: Parameters<typeof testProjectHub>[0] } & Partial<OwnerConnection>) {
  return Layer.unwrap(Effect.map(testProjectHub(watch), (hub) => connectedTo(hub, operations)));
}

const Message = UiSchema.TaggedEnum({ ChangedRoute: { route: ProjectsRoute } });

const ProjectsPage = Html.component({
  name: "ProjectsPage",
  props: Schema.Struct({ route: ProjectsRoute }),
  model: ProjectsRoute,
  message: Message,
})
  .make({
    init: ($) => $.set($.props.route),
    update: { ChangedRoute: ($, { route }) => $.set(route) },
    subscriptions: ({ model }) => [
      Router.subscription(ProjectsRoute, model, (route) => Message.ChangedRoute({ route })),
    ],
    view: (h, route) => Projects(h, { props: { owner: "tester", route, admin: true } }),
  })
  .pipe(
    Component.provide([
      {
        provider: OpenProjectList,
        props: (_: { readonly route: ProjectsRoute }, route: ProjectsRoute) => ({
          owner: "tester",
          route,
        }),
      },
    ]),
  );

const projectRoute = (id: string, search: ProjectRoute["search"] = {}) =>
  AppRoute.Project({ params: { projectId: id }, search });

function openPage(
  services: Layer.Layer<OwnerClient | Hub>,
  route: ProjectsRoute = projectRoute(other),
) {
  const history = Router.memoryHistory(AppRoute.print(route));

  return Effect.gen(function* () {
    const preferences = yield* testPreferences;

    const context = yield* Layer.build(
      Layer.mergeAll(
        services,
        preferences.layer,
        FileUpload.layer,
        LiveFleet.toLayer(() => Stream.never),
        MachineIcons.toLayer(() => Stream.never),
        LiveRuns.toLayer(() => Stream.never),
        CurrentSession.toLayer(() => Stream.never),
        CurrentLayout.toLayer(() => Stream.never),
        Reactivity.layer,
        Layer.mock(RepositoryLayoutService, {}),
        Router.memory({ ...routing, history }),
      ),
    );

    const play = yield* HtmlPlay.make(ProjectsPage, { route }).pipe(Effect.provide(context));
    const { navigate } = yield* Router.Router.pipe(Effect.provide(context));

    const visit = (next: ProjectsRoute) =>
      navigate(AppRoute.print(next)).pipe(Effect.andThen(TestHost.settle));

    return { play, history, visit };
  });
}

const button = (name: string) => HtmlLocator.role("button", { name });
const link = (name: string) => HtmlLocator.role("link", { name });
const orchard = (id: string) => link("Orchard · " + id);
const title = HtmlLocator.role("textbox", { name: "Title" });

test(
  "a link to a project opens it",
  testEffect(() =>
    Effect.gen(function* () {
      const services = projectLayer({
        request: () => Effect.fail(new Denied()),
        watch: () => Stream.make(snapshot).pipe(Stream.concat(Stream.never)),
      });

      const { play } = yield* openPage(services, projectRoute(projectId));

      assert.equal(play.root.get(orchard(projectId)).attrs?.["aria-current"], "page");
      assert.equal(play.root.get(orchard(other)).attrs?.href, AppRoute.print(projectRoute(other)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "undoing a group deletion keeps its uploaded icon",
  testEffect(() =>
    Effect.gen(function* () {
      const group = {
        id: other,
        name: "Garden",
        color: "green",
        icon: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABAAAAA",
      } as const;

      const services = projectLayer({
        request: () => Effect.never,
        watch: () =>
          Stream.make({
            ...snapshot,
            directory: {
              revision: 1,
              groups: [group],
              appearances: [{ projectId, groupId: group.id, icon: null, revision: 1 }],
            },
          }).pipe(Stream.concat(Stream.never)),
      });

      const { play } = yield* openPage(services, AppRoute.Projects());

      yield* play.click(button("View options"));
      yield* play.click(HtmlLocator.role("tab", { name: "Groups" }));
      yield* play.click(button("Edit Garden"));
      yield* play.click(button("Delete group"));
      yield* play.click(button("Undo"));
      yield* play.click(button("Edit Garden"));
      assert(
        play.root.query(Locator.inside(button("Group icon"), Locator.attr("src", group.icon))),
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "groups can still be managed when their last project is gone",
  testEffect(() =>
    Effect.gen(function* () {
      const group = { id: other, name: "Garden", color: null, icon: null };

      const services = projectLayer({
        request: () => Effect.never,
        watch: () =>
          Stream.make({
            ...snapshot,
            projects: [],
            directory: { revision: 1, groups: [group], appearances: [] },
          }).pipe(Stream.concat(Stream.never)),
      });

      const { play } = yield* openPage(services, AppRoute.Projects());
      yield* play.click(button("Manage groups"));
      yield* play.expect(HtmlLocator.role("button", { name: /Garden/ })).toExist();
      assert(play.root.query(HtmlLocator.role("dialog", { name: "View options" })));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an unsaved group survives a dropped connection and submits its original revision",
  testEffect(() =>
    Effect.gen(function* () {
      const group = { id: other, name: "Garden", color: null, icon: null };

      const holding = (projects: ReadonlyArray<string>): Snapshot => ({
        ...snapshot,
        directory: {
          revision: projects.length,
          groups: [group],
          appearances: projects.map((id) => ({
            projectId: id,
            groupId: group.id,
            icon: null,
            revision: 1,
          })),
        },
      });

      const state = yield* SubscriptionRef.make<Snapshot | null>(holding([other]));
      const saved = yield* Deferred.make<DirectoryChange>();

      const services = projectLayer({
        watch: () =>
          SubscriptionRef.changes(state).pipe(
            Stream.mapEffect((value) =>
              value === null ? Effect.fail(new ProjectsUnavailable()) : Effect.succeed(value),
            ),
          ),
        save: () => Effect.die("Unexpected project change"),
        arrange: (change) => Deferred.succeed(saved, change).pipe(Effect.as({ revision: 3 })),
      });

      const { play } = yield* openPage(services, AppRoute.Projects());
      const name = HtmlLocator.role("textbox", { name: "Name" });

      yield* play.click(button("View options"));
      yield* play.click(HtmlLocator.role("tab", { name: "Groups" }));
      yield* play.click(button("Edit Garden"));
      yield* play.type(name, "Allotment");
      yield* SubscriptionRef.set(state, null);
      yield* TestHost.settle;
      yield* SubscriptionRef.set(state, holding([other, projectId]));
      yield* TestClock.adjust("3 seconds");
      yield* play.click(button("Apply"));
      assert.deepEqual(yield* Deferred.await(saved), {
        _tag: "SaveGroups",
        revision: 1,
        groups: [{ ...group, name: "Allotment" }],
        members: {},
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project moved from its menu is in its new group, with the focus still on it",
  testEffect(() =>
    Effect.gen(function* () {
      const group = {
        id: "3f1c9a52-7d0e-4b8a-9c36-5e2b7f4d1a60",
        name: "Garden",
        color: null,
        icon: null,
      };

      const state = yield* SubscriptionRef.make<Snapshot>({
        ...snapshot,
        directory: { revision: 1, groups: [group], appearances: [] },
      });

      const services = projectLayer({
        watch: () => SubscriptionRef.changes(state),
        arrange: () =>
          SubscriptionRef.update(state, (data) => ({
            ...data,
            directory: {
              revision: 2,
              groups: [group],
              appearances: [{ projectId, groupId: group.id, icon: null, revision: 1 }],
            },
          })).pipe(Effect.as({ revision: 2 })),
      });

      const { play } = yield* openPage(services);
      const row = orchard(projectId);
      yield* play.focus(row);
      yield* play.press("ContextMenu");
      yield* play.focus(HtmlLocator.role("menuitem", { name: "Move to group" }));
      yield* play.press("ArrowRight");
      yield* play.click(HtmlLocator.role("menuitemradio", { name: "Garden" }));

      assert(play.root.query(Locator.inside(Locator.attr("data-sortable-list", group.id), row)));
      yield* play.expect(row).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a save unlocks the project once the live update has the new appearance",
  testEffect(() =>
    Effect.gen(function* () {
      const state = yield* SubscriptionRef.make<Snapshot>(snapshot);
      const appearance = yield* Deferred.make<{ revision: number }>();
      const watches = yield* Ref.make(0);

      const services = projectLayer({
        watch: () =>
          Stream.unwrap(
            Ref.update(watches, (count) => count + 1).pipe(
              Effect.as(SubscriptionRef.changes(state)),
            ),
          ),
        save: (command) =>
          Effect.gen(function* () {
            const { commandId, projectId: id } = command;
            yield* SubscriptionRef.update(state, (data) => ({
              ...data,
              projects: data.projects.map((p) =>
                p.projectId === id ? { ...p, name: "Garden", revision: 2 } : p,
              ),
            }));

            const { revision } = yield* Deferred.await(appearance);

            return {
              commandId,
              projectId: id,
              status: "Saved" as const,
              revision: 2,
              directoryRevision: revision,
            };
          }),
      });

      const { play } = yield* openPage(services);

      yield* play.click(button("Edit project"));
      yield* play.type(HtmlLocator.role("textbox", { name: "Project name" }), "Garden");
      yield* play.click(HtmlLocator.role("button", { name: /Project icon/ }));
      yield* play.click(HtmlLocator.role("radio", { name: "leaf" }));
      yield* play.click(button("Back to project"));
      yield* play.click(button("Save changes"));
      yield* play.expect(button("Saving…")).toBeDisabled();
      assert(play.root.query(HtmlLocator.role("dialog", { name: "Edit project" })));
      yield* Deferred.succeed(appearance, { revision: 1 });
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      yield* play.expect(HtmlLocator.role("heading", { name: "Garden" })).toBeFocused();
      yield* play.expect(button("Edit project")).toBeDisabled();

      yield* SubscriptionRef.update(state, (data) => ({
        ...data,
        directory: {
          ...data.directory,
          revision: 1,
          appearances: [{ projectId: other, revision: 1, icon: "leaf" as const, groupId: null }],
        },
      }));
      yield* TestHost.settle;
      yield* play.click(button("Edit project"));
      yield* play.expect(HtmlLocator.role("dialog", { name: "Edit project" })).toExist();
      assert.equal(yield* Ref.get(watches), 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const confirmation of [{ directoryRevision: null }, {}]) {
  test(
    "a rename keeps the chosen icon when its save is " +
      ("directoryRevision" in confirmation ? "refused" : "unconfirmed"),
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
              ...confirmation,
            }),
        });

        const { play } = yield* openPage(services);

        const icon = HtmlLocator.role("button", { name: /Project icon/ });
        const leaf = HtmlLocator.role("radio", { name: "leaf" });
        yield* play.click("Edit project");
        yield* play.type(HtmlLocator.role("textbox", { name: "Project name" }), "Garden");
        yield* play.click(icon);
        yield* play.click(leaf);
        yield* play.click(button("Back to project"));
        yield* play.click("Save changes");
        yield* play.expect(Locator.text("Name saved.")).toExist();
        yield* play.expect(icon).toExist();
        yield* play.click(icon);
        assert(HtmlLocator.checked(play.root.get(leaf)));
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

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
            assert(command._tag === "Rename");
            assert.equal(command.projectId, other);
            assert(command.appearance);
            yield* Deferred.succeed(rename, undefined);
            yield* Deferred.await(renamed).pipe(
              Effect.onInterrupt(() => Deferred.interrupt(applied)),
            );

            yield* Deferred.succeed(applied, command.appearance.icon);

            return {
              commandId: command.commandId,
              projectId: command.projectId,
              revision: 2,
              directoryRevision: 1,
              status: "Saved" as const,
            };
          }),
      });

      const context = yield* Layer.build(services);
      yield* Effect.gen(function* () {
        const { play } = yield* openPage(Layer.succeedContext(context));
        yield* play.click("Edit project");
        yield* play.type(HtmlLocator.role("textbox", { name: "Project name" }), "Garden");
        yield* play.click(HtmlLocator.role("button", { name: /Project icon/ }));
        yield* play.click(HtmlLocator.role("radio", { name: "leaf" }));
        yield* play.click(button("Back to project"));
        yield* play.click("Save changes");
        assert(yield* Deferred.isDone(rename));
      }).pipe(Effect.scoped);
      yield* Deferred.succeed(renamed, undefined);
      assert.equal(yield* Deferred.await(applied), "leaf");
    }).pipe(Effect.provide(TestHost.layer())),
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
              return yield* new Conflict();
            }

            return { commandId, projectId: id, revision: 2, status: "Saved" as const };
          }),
      });

      const { play } = yield* openPage(services);

      yield* play.click(button("Link repos"));

      for (const name of [/api/, /app/, /web/]) {
        yield* play.click(HtmlLocator.role("checkbox", { name }));
      }

      yield* play.click(Locator.inside(HtmlLocator.role("dialog"), button("Link repos")));
      yield* play.expect(Locator.text("project isn't ready yet")).toExist();
      yield* play.click(button("Retry"));
      yield* play.expect(Locator.text("Some repositories couldn’t be linked")).toExist();
      assert.deepEqual(
        sent.map(({ key }) => key),
        [
          "remote:example.test/api",
          "remote:example.test/app",
          "remote:example.test/app",
          "remote:example.test/web",
        ],
      );
      assert.deepEqual(sent[2], sent[1]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

function savedProjects({ reply = Effect.void }: { reply?: Effect.Effect<void> } = {}) {
  return Effect.gen(function* () {
    const state = yield* SubscriptionRef.make<Snapshot>(snapshot);

    const services = projectLayer({
      watch: () => SubscriptionRef.changes(state),
      request: () => Effect.fail(new Denied()),
      save: (command) =>
        Effect.gen(function* () {
          const { commandId, projectId: id } = command;
          assert(command._tag === "Create" || command._tag === "Delete");
          yield* reply;
          yield* SubscriptionRef.update(state, (data) => ({
            ...data,
            projects:
              command._tag === "Create"
                ? [
                    ...data.projects,
                    { projectId: id, name: command.name, revision: 1, links: [], references: [] },
                  ]
                : data.projects.filter((project) => project.projectId !== id),
          }));

          return { commandId, projectId: id, status: "Saved" as const, revision: 1 };
        }),
    });

    return { state, services };
  });
}

const current = (name: Locator.Locator) => Locator.and(name, Locator.attr("aria-current", "page"));
const projectUrl = (id: string) => AppRoute.print(projectRoute(id));

test(
  "Back shows the project before this one without its draft",
  testEffect(() =>
    Effect.gen(function* () {
      const { services } = yield* savedProjects();
      const { play, history, visit } = yield* openPage(services);

      yield* visit(projectRoute(projectId));
      yield* play.expect(current(orchard(projectId))).toExist();
      yield* play.click("Add folder");
      yield* play.type(title, "Climate station");

      history.go(-1);
      yield* play.expect(current(orchard(other))).toExist();
      yield* play.expect(title).toBeAbsent();

      history.go(1);
      yield* play.expect(current(orchard(projectId))).toExist();
      assert(!play.root.query(title));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project created from a group opens at its own URL, and Back returns to that group",
  testEffect(() =>
    Effect.gen(function* () {
      const group = { id: other, name: "Garden", color: null, icon: null };
      const { state, services } = yield* savedProjects();
      yield* SubscriptionRef.update(state, (data) => ({
        ...data,
        directory: { ...data.directory, groups: [group] },
      }));

      const overview = AppRoute.Projects({ search: { group: ChosenGroup.make(group.id) } });
      const { play, history } = yield* openPage(services, overview);

      yield* play.click(button("Create project"));
      const form = HtmlLocator.role("dialog", { name: "Create project" });
      const chosen = Locator.inside(form, HtmlLocator.role("combobox", { name: "Group" }));
      assert.equal(HtmlLocator.value(play.root.get(chosen)), group.id);

      yield* play.type(HtmlLocator.role("textbox", { name: "Project name" }), "Seedlings");
      yield* play.change(chosen, "");
      yield* play.click(Locator.inside(form, button("Create project")));
      yield* play.expect(HtmlLocator.role("heading", { name: "Seedlings" })).toBeFocused();
      yield* play.expect(Locator.text("Changes saved.")).toExist();

      const { projects } = yield* SubscriptionRef.get(state);
      const created = projects.find(({ name }) => name === "Seedlings");
      assert(created);
      assert.deepEqual(history.entries(), [
        AppRoute.print(overview),
        projectUrl(created.projectId),
      ]);
      assert.equal(play.root.get(link("All projects")).attrs?.href, AppRoute.print(overview));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a link to a group keeps it chosen when one project is left, and it can be cleared",
  testEffect(() =>
    Effect.gen(function* () {
      const group = { id: other, name: "Garden", color: null, icon: null };
      const { state, services } = yield* savedProjects();
      yield* SubscriptionRef.update(state, (data) => ({
        ...data,
        projects: data.projects.slice(0, 1),
        directory: { ...data.directory, groups: [group] },
      }));

      const overview = AppRoute.Projects({ search: { group: ChosenGroup.make(group.id) } });
      const { play, history, visit } = yield* openPage(services, overview);
      yield* play.expect(button("Remove filter: Garden, group")).toExist();

      yield* play.click(button("Create project"));
      const form = HtmlLocator.role("dialog", { name: "Create project" });
      const chosen = Locator.inside(form, HtmlLocator.role("combobox", { name: "Group" }));
      assert.equal(HtmlLocator.value(play.root.get(chosen)), group.id);
      yield* play.click(Locator.inside(form, button("Cancel")));

      yield* play.click(button("Remove filter: Garden, group"));
      assert.equal(history.entries().at(-1), "/projects");
      yield* play.expect(button("Filters")).toBeFocused();

      yield* play.click(button("View options"));
      yield* play.click(HtmlLocator.role("switch", { name: "Groups" }));
      yield* play.click(button("Apply"));
      yield* visit(overview);
      yield* play.click(button("Remove filter: Garden, group"));
      yield* play.expect(button("Filters")).toBeAbsent();
      yield* play.expect(button("View options")).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "creating a project offers the repositories that aren't in one, in the same group",
  testEffect(() =>
    Effect.gen(function* () {
      const group = { id: other, name: "Garden", color: null, icon: null };
      const { state, services } = yield* savedProjects();
      const offer = button("Create from repositories instead");
      const overview = AppRoute.Projects({ search: { group: ChosenGroup.make(group.id) } });
      yield* SubscriptionRef.update(state, (data) => ({
        ...data,
        directory: { ...data.directory, groups: [group] },
      }));

      const { play } = yield* openPage(services, overview);
      yield* play.click(button("Create project"));
      assert(!play.root.query(offer));

      yield* SubscriptionRef.update(state, (data) => ({
        ...data,
        repositories: [{ key: "remote:example.test/pump", label: "pump" }],
      }));
      yield* play.click(offer);
      yield* play
        .expect(HtmlLocator.role("dialog", { name: "Create projects from repositories" }))
        .toExist();
      yield* play.expect(HtmlLocator.role("checkbox", { name: "pump" })).toExist();
      yield* play
        .expect(HtmlLocator.role("group", { name: "Repositories without a project" }))
        .toBeFocused();
      const chosen = HtmlLocator.role("combobox", { name: "Group" });
      assert.equal(HtmlLocator.value(play.root.get(chosen)), group.id);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "deleting the open project returns to the overview, and Back can't return to it",
  testEffect(() =>
    Effect.gen(function* () {
      const { services } = yield* savedProjects();
      const { play, history } = yield* openPage(services);

      yield* play.click(button("Edit project"));
      yield* play.click(button("Delete project"));
      yield* play.click(button("Delete project"));
      yield* play.expect(HtmlLocator.role("navigation", { name: "Projects" })).toBeAbsent();
      yield* play.expect(link("Orchard")).toExist();
      assert.deepEqual(history.entries(), [AppRoute.Projects.href()]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project deleted elsewhere says so in place, and the others stay a click away",
  testEffect(() =>
    Effect.gen(function* () {
      const { state, services } = yield* savedProjects();
      const { play, history } = yield* openPage(services);

      yield* play.click(button("Edit project"));
      yield* SubscriptionRef.update(state, (data) => ({
        ...data,
        projects: data.projects.filter((project) => project.projectId !== other),
      }));
      yield* play
        .expect(HtmlLocator.role("heading", { name: "This project isn't in your list" }))
        .toExist();
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      yield* play.expect(link("Orchard")).toExist();
      assert.deepEqual(history.entries(), [projectUrl(other)]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "going Back to another project during a deletion stays on that project",
  testEffect(() =>
    Effect.gen(function* () {
      const reply = yield* Deferred.make<void>();
      const { services } = yield* savedProjects({ reply: Deferred.await(reply) });
      const { play, history, visit } = yield* openPage(services);

      yield* visit(projectRoute(projectId));
      yield* play.click(button("Edit project"));
      yield* play.click(button("Delete project"));
      yield* play.click(button("Delete project"));
      history.go(-1);
      yield* play.expect(current(orchard(other))).toExist();

      yield* Deferred.succeed(reply, undefined);
      yield* play.expect(current(link("Orchard"))).toExist();
      assert.deepEqual(history.entries(), [projectUrl(other), projectUrl(projectId)]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a new project can't be started until the save before it finishes",
  testEffect(() =>
    Effect.gen(function* () {
      const reply = yield* Deferred.make<void>();
      const { services } = yield* savedProjects({ reply: Deferred.await(reply) });
      const { play, visit } = yield* openPage(services);

      yield* play.click(button("Edit project"));
      yield* play.click(button("Delete project"));
      yield* play.click(button("Delete project"));
      yield* visit(AppRoute.Projects());
      yield* play.expect(button("Create project")).toBeDisabled();

      yield* Deferred.succeed(reply, undefined);
      yield* play.expect(button("Create project")).toBeDisabled(false);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a new project starts without a group when the overview isn't showing the one in its link",
  testEffect(() =>
    Effect.gen(function* () {
      const group = { id: other, name: "Garden", color: null, icon: null };
      const { state, services } = yield* savedProjects();
      yield* SubscriptionRef.update(state, (data) => ({
        ...data,
        directory: { ...data.directory, groups: [group] },
      }));

      const { play } = yield* openPage(
        services,
        AppRoute.Projects({ search: { group: ChosenGroup.make(group.id) } }),
      );

      yield* play.click(HtmlLocator.role("button", { name: /^View options/ }));
      yield* play.click(HtmlLocator.role("switch", { name: "Hide empty groups" }));
      yield* play.click(button("Apply"));
      yield* play.click(button("Create project"));
      const chosen = HtmlLocator.role("combobox", { name: "Group" });
      assert.equal(HtmlLocator.value(play.root.get(chosen)), "");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a filtered overview doesn't say nothing matches before the machines' repositories arrive",
  testEffect(() =>
    Effect.gen(function* () {
      const { services } = yield* savedProjects();

      const { play } = yield* openPage(
        services,
        AppRoute.Projects({ search: { filters: ["toPush"] } }),
      );

      yield* play.expect(button("Create project")).toExist();
      assert(!play.root.query(Locator.text("No projects match.")));
      assert(!play.root.query(Locator.text("0 projects found")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the Open problems filter follows a problem as soon as you add it and mark it fixed",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
      const hub = yield* testSessionHub;
      const filtered = AppRoute.Projects({ search: { filters: ["openProblems"] } });
      const problems = projectRoute(orchardId, { tab: "problems" });
      const { play, visit } = yield* openPage(hub.layer, filtered);
      assert(play.root.query(Locator.text("No projects match.")));

      yield* visit(problems);
      yield* play.click(button("Add problem"));
      yield* play.type(HtmlLocator.role("textbox", { name: "Title" }), "The seed fails");
      yield* play.click(Locator.inside(HtmlLocator.role("dialog"), button("Add problem")));
      yield* TestHost.settle;
      yield* visit(filtered);
      assert(play.root.query(link("Orchard")));

      yield* visit(problems);
      yield* play.click(button("Mark fixed: The seed fails"));
      yield* TestHost.settle;
      yield* visit(filtered);
      assert(play.root.query(Locator.text("No projects match.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "creating several projects keeps its dialog open until the hub answers, and a lost reply can be retried",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
      const pump = { key: "remote:example.test/pump", label: "pump" };

      const state = yield* SubscriptionRef.make<Snapshot>({
        ...snapshot,
        projects: [],
        repositories: [pump],
      });

      const replied = yield* Deferred.make<void>();
      const links: Array<ProjectCommand> = [];
      const { request } = yield* testSessionHub;

      const services = projectLayer({
        request,
        watch: () => SubscriptionRef.changes(state),
        save: Effect.fnUntraced(function* (command) {
          const { commandId, projectId: id } = command;

          if (command._tag === "Link") {
            links.push(command);
            const { linkId, key, purpose } = command;
            yield* SubscriptionRef.update(state, (data) => ({
              ...data,
              projects: [
                {
                  projectId: id,
                  name: "pump",
                  revision: 2,
                  links: [{ linkId, key, purpose, revision: 1, copies: [] }],
                  references: [],
                },
              ],
            }));

            if (links.length === 1) {
              yield* Deferred.await(replied);

              return yield* new ProjectsUnavailable();
            }
          }

          return { commandId, projectId: id, revision: 1, status: "Saved" as const };
        }),
      });

      const { play } = yield* openPage(services, AppRoute.Projects());
      const dialog = HtmlLocator.role("dialog", { name: "Create projects from repositories" });
      yield* play.click(button("Create from repositories"));
      yield* play.click(HtmlLocator.role("checkbox", { name: /pump/ }));
      yield* play.click(Locator.inside(dialog, button("Create project")));

      assert.equal(play.root.get(button("Cancel")).attrs?.disabled, "");
      assert(!play.root.query(button("Close")));

      yield* Deferred.succeed(replied, undefined);
      yield* play.click(button("Try again"));
      yield* play.expect(Locator.text("Changes saved.")).toExist();
      assert(!play.root.query(dialog));
      assert.deepEqual(links[1], links[0]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the phone list shows open problems and waits for More details before reading costs in name order",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestMediaQueries.set(phoneWidth, true);
      yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
      const hub = yield* testSessionHub;
      hub.problems.push(testProblem("The seed fails"));
      yield* Ref.set(hub.usage, usageCosting({ [orchardId]: { "2026-09-01": 5 } }));
      const { play } = yield* openPage(hub.layer, AppRoute.Projects());

      yield* play.expect(Locator.inside(link("Orchard"), Locator.text("1 open problem"))).toExist();
      assert(!hub.requests.some(({ tag }) => tag === "Usage"));
      yield* play.click(button("View options"));
      yield* play.click(HtmlLocator.role("switch", { name: "More details" }));
      yield* play.click(button("Apply"));
      yield* play.expect(Locator.text("$5.00", { exact: true })).toExist();
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestMediaQueries.layer))),
  ),
);

test(
  "projects sorted by cost start with the most expensive, and each opens with its own usage",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-09-02T00:00:00Z"));
      const hub = yield* testSessionHub;

      yield* Ref.set(
        hub.usage,
        usageCosting({ [orchardId]: { "2026-09-01": 5 }, [workshopId]: { "2026-09-01": 20 } }),
      );

      const reads = () =>
        hub.requests
          .filter(({ tag }) => tag === "Usage")
          .map(({ payload }) => Schema.decodeUnknownSync(UsageRead)(payload));

      const { play, visit } = yield* openPage(hub.layer, AppRoute.Projects());
      const names = HtmlLocator.role("link", { name: /^(Orchard|Workshop)$/ });
      const listed = () => play.root.all(names).map(({ attrs }) => attrs?.["aria-label"]);

      yield* play.expect(Locator.text("$20.00", { exact: true })).toExist();
      assert.deepEqual(listed(), ["Orchard", "Workshop"]);
      assert.equal(reads().at(-1)?.by, "project");

      yield* play.click(button("Sort by Cost"));
      assert.deepEqual(listed(), ["Workshop", "Orchard"]);

      yield* visit(projectRoute(orchardId, { tab: "usage" }));
      yield* play.expect(HtmlLocator.role("figure", { name: "Daily cost" })).toExist();
      assert.equal(reads().at(-1)?.project, orchardId);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "pending counts keep their badges without announcing a number",
  testEffect(() =>
    Effect.gen(function* () {
      const services = projectLayer({
        watch: () => Stream.make(snapshot).pipe(Stream.concat(Stream.never)),
      });

      const { play } = yield* openPage(services, projectRoute(projectId));

      const pending = Locator.inside(
        HtmlLocator.role("link", { name: /^Problems/ }),
        Locator.attr("aria-hidden", "true"),
      );

      assert.equal(Locator.textOf(play.root.get(pending)), "…");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Back returns to the tab you came from, and the tabs total its open problems, Library items and repositories",
  testEffect(() =>
    Effect.gen(function* () {
      const saved = (project: string, kind: "document" | "model", items: number) => ({
        project,
        kind,
        items,
        folder: null,
        machine: null,
      });

      const hub = yield* sessionHubWithLibrary(
        [],
        [saved(orchardId, "model", 2), saved(orchardId, "document", 1), saved(other, "model", 5)],
      );

      hub.problems.push(
        testProblem("The seed fails"),
        testProblem("The guide lies", { status: "fixed" }),
      );

      const { play, history, visit } = yield* openPage(hub.layer, projectRoute(orchardId));

      const tabs = () =>
        play.root
          .all(
            Locator.inside(
              HtmlLocator.role("navigation", { name: "Project" }),
              HtmlLocator.role("link"),
            ),
          )
          .map((tab) => ({
            text: Locator.textOf(tab),
            open: tab.attrs?.["aria-current"] === "page",
          }));

      const opened = () => tabs().flatMap(({ text, open }) => (open ? [text] : []));

      assert.deepEqual(
        tabs().map(({ text }) => text),
        ["Overview", "Problems1", "Library3", "Resources", "Repos0", "Sessions", "Usage"],
      );

      yield* visit(projectRoute(orchardId, { tab: "problems" }));
      yield* visit(projectRoute(orchardId, { tab: "resources" }));
      assert.deepEqual(opened(), ["Resources"]);
      history.go(-1);
      yield* TestHost.settle;
      assert.deepEqual(opened(), ["Problems1"]);
      assert(play.root.query(button("Mark fixed: The seed fails")));
      history.go(-1);
      yield* TestHost.settle;
      assert.deepEqual(opened(), ["Overview"]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const renamed = (name: string, revision: number): Snapshot => ({
  ...snapshot,
  projects: snapshot.projects.map((project) =>
    project.projectId === other ? { ...project, name, revision } : project,
  ),
});

const countedProjects = Effect.gen(function* () {
  const state = yield* SubscriptionRef.make<Snapshot | null>(snapshot);
  const open = yield* Ref.make(0);

  const watch = () =>
    Stream.unwrap(
      Effect.acquireRelease(
        Ref.update(open, (count) => count + 1),
        () => Ref.update(open, (count) => count - 1),
      ).pipe(Effect.as(SubscriptionRef.changes(state))),
    ).pipe(
      Stream.mapEffect((projects) =>
        projects ? Effect.succeed(projects) : Effect.fail(new ProjectsUnavailable()),
      ),
    );

  return { state, open, watch };
});

test(
  "a background tab stops watching, and keeps its page until it has caught up",
  testEffect(() =>
    Effect.gen(function* () {
      const { state, open, watch } = yield* countedProjects;

      const { play } = yield* openPage(
        projectLayer({ watch, save: () => Effect.die("Unexpected project change") }),
      );

      yield* TestHost.settle;
      const before = play.root.text();
      assert.equal(yield* Ref.get(open), 1);

      yield* TestHost.setVisible(false);
      yield* TestHost.settle;
      assert.equal(yield* Ref.get(open), 0);
      assert.equal(play.root.text(), before);

      yield* SubscriptionRef.set(state, null);
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;
      assert.equal(play.root.text(), before);

      yield* SubscriptionRef.set(state, renamed("Garden", 2));
      yield* TestClock.adjust("3 seconds");
      yield* play.expect(HtmlLocator.role("heading", { name: "Garden" })).toExist();
      assert.equal(yield* Ref.get(open), 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a change made while the connection is down appears when it returns",
  testEffect(() =>
    Effect.gen(function* () {
      const state = yield* SubscriptionRef.make<Snapshot>(snapshot);
      const watch = () => SubscriptionRef.changes(state);
      const hub = yield* testProjectHub(watch);
      const { play } = yield* openPage(connectedTo(hub));

      yield* TestHost.settle;
      const before = play.root.text();
      yield* play.expect(HtmlLocator.role("heading", { name: "Orchard" })).toExist();

      yield* SubscriptionRef.set(hub.connection, null);
      yield* SubscriptionRef.set(hub.status, "Reconnecting");
      yield* SubscriptionRef.set(state, renamed("Garden", 2));
      yield* TestHost.settle;
      assert.equal(play.root.text(), before);

      yield* SubscriptionRef.set(hub.connection, yield* projectConnection(watch));
      yield* TestHost.settle;
      yield* play.expect(HtmlLocator.role("heading", { name: "Garden" })).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a page opened while the hub can't be reached says so, then loads when it can",
  testEffect(() =>
    Effect.gen(function* () {
      const hub = yield* testProjectHub(() => Stream.never);
      yield* SubscriptionRef.set(hub.connection, null);
      yield* SubscriptionRef.set(hub.status, "Reconnecting");
      const { play } = yield* openPage(connectedTo(hub));

      assert(play.root.query(Locator.text("Can't reach the hub. Reconnecting…")));

      yield* SubscriptionRef.set(
        hub.connection,
        yield* projectConnection(() => Stream.make(snapshot).pipe(Stream.concat(Stream.never))),
      );
      yield* TestHost.settle;
      yield* play.expect(HtmlLocator.role("heading", { name: "Orchard" })).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "projects disappear when the hub ends the watch because the person lost access",
  testEffect(() =>
    Effect.gen(function* () {
      const access = yield* SubscriptionRef.make(true);

      const { play } = yield* openPage(
        projectLayer({
          watch: () =>
            SubscriptionRef.changes(access).pipe(
              Stream.mapEffect((allowed) =>
                allowed ? Effect.succeed(snapshot) : Effect.fail(new Denied()),
              ),
            ),
        }),
      );

      assert(play.root.query(orchard(other)));
      yield* SubscriptionRef.set(access, false);
      yield* TestHost.settle;
      yield* play
        .expect(
          Locator.text(
            "You don't have access to these projects. Sign in again. If a change wasn't confirmed, check whether it was saved before trying again.",
          ),
        )
        .toExist();
      assert(!play.root.query(orchard(other)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a tab opened in the background while the hub starts loads its page and stops watching",
  testEffect(() =>
    Effect.gen(function* () {
      const { state, open, watch } = yield* countedProjects;
      yield* SubscriptionRef.set(state, null);
      yield* TestHost.setVisible(false);

      const { play } = yield* openPage(
        projectLayer({ watch, save: () => Effect.die("Unexpected project change") }),
      );

      yield* TestHost.settle;
      yield* SubscriptionRef.set(state, snapshot);
      yield* TestClock.adjust("3 seconds");
      yield* play.expect(HtmlLocator.role("heading", { name: "Orchard" })).toExist();
      assert.equal(yield* Ref.get(open), 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a change the hub confirms after you leave the tab shows as saved when you return",
  testEffect(() =>
    Effect.gen(function* () {
      const { state, watch } = yield* countedProjects;
      const confirmed = yield* Deferred.make<void>();

      const { play } = yield* openPage(
        projectLayer({
          watch,
          save: ({ commandId, projectId: id }) =>
            Deferred.await(confirmed).pipe(
              Effect.as({ projectId: id, commandId, revision: 2, status: "Saved" as const }),
            ),
        }),
      );

      yield* play.click("Edit project");
      yield* play.type(HtmlLocator.role("textbox", { name: "Project name" }), "Garden");
      yield* play.click("Save changes");
      yield* TestHost.setVisible(false);
      yield* TestHost.settle;
      yield* SubscriptionRef.set(state, renamed("Garden", 2));
      yield* Deferred.succeed(confirmed, undefined);
      yield* TestHost.settle;
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;

      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      yield* play.expect(HtmlLocator.role("heading", { name: "Garden" })).toExist();
      yield* play.click(button("Edit project"));
      assert(play.root.query(HtmlLocator.role("dialog", { name: "Edit project" })));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a service dialog keeps the resources tab mounted and protects an edited title",
  testEffect(() =>
    Effect.gen(function* () {
      const hub = yield* testSessionHub;

      const { play, visit } = yield* openPage(
        hub.layer,
        projectRoute(orchardId, { tab: "resources" }),
      );

      const editor = HtmlLocator.role("dialog", { name: "Add service" });
      yield* play.click(button("Add service"));
      yield* play.expect(editor).toExist();
      yield* visit(projectRoute(orchardId, { tab: "problems" }));
      assert.equal(play.root.query(editor), undefined);
      assert(play.root.query(button("Add problem")));

      yield* visit(projectRoute(orchardId, { tab: "resources" }));
      assert.equal(play.root.query(editor), undefined);
      yield* play.click(button("Add service"));
      const resources = HtmlLocator.role("region", { name: "Resources" });
      yield* play.expect(resources).toExist();
      yield* play.expect(Locator.inside(editor, button("Close"))).toExist();
      yield* play.type(title, "Planning");
      yield* play.expect(Locator.inside(editor, button("Close"))).toBeAbsent();
      yield* play.click("Cancel");
      yield* play.expect(editor).toBeAbsent();
      yield* play.expect(resources).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "phone service links keep the board number in the edit action and show it for repeated names",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestMediaQueries.set(phoneWidth, true);

      const board = (boardId: string) => ({
        linkId: crypto.randomUUID(),
        label: "Planning",
        purpose: "",
        revision: 2,
        target: { _tag: "JiraBoard" as const, site: "garden.atlassian.net", boardId },
      });

      const project = {
        projectId,
        name: "Orchard",
        revision: 2,
        links: [],
        references: [board("42")],
      };

      const state = yield* SubscriptionRef.make<Snapshot>({ ...snapshot, projects: [project] });
      const services = projectLayer({ watch: () => SubscriptionRef.changes(state) });
      const { play } = yield* openPage(services, projectRoute(projectId, { tab: "resources" }));
      const full = Locator.text("garden.atlassian.net · Board 42", { exact: true });
      assert(!play.root.query(full));
      assert(play.root.query(Locator.text("garden.atlassian.net", { exact: true })));
      assert(play.root.query(HtmlLocator.role("button", { name: /Edit Planning.*Board 42/u })));
      assert(
        play.root.query(
          Locator.attr("href", "https://garden.atlassian.net/secure/RapidBoard.jspa?rapidView=42"),
        ),
      );

      yield* SubscriptionRef.set(state, {
        ...snapshot,
        projects: [{ ...project, revision: 3, references: [...project.references, board("47")] }],
      });
      yield* TestHost.settle;
      assert(play.root.query(full));
      assert(play.root.query(Locator.text("garden.atlassian.net · Board 47", { exact: true })));
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestMediaQueries.layer))),
  ),
);

test(
  "a keyboard move sends the service order at the current project revision",
  testEffect(() =>
    Effect.gen(function* () {
      const references = ["Staging", "Production"].map((label, index) => ({
        linkId: crypto.randomUUID(),
        label,
        purpose: "",
        revision: index + 2,
        target: {
          _tag: "AwsAccount" as const,
          accountId: index === 0 ? "123456789012" : "210987654321",
        },
      }));

      const withServices = yield* SubscriptionRef.make<Snapshot>({
        ...snapshot,
        projects: [{ projectId, name: "Orchard", revision: 3, links: [], references }],
      });

      const sent: ProjectCommand[] = [];

      const services = projectLayer({
        watch: () => SubscriptionRef.changes(withServices),
        save: (command) => {
          sent.push(command);

          return Effect.succeed({
            commandId: command.commandId,
            projectId,
            revision: 4,
            status: "Saved" as const,
          });
        },
      });

      const { play } = yield* openPage(services, projectRoute(projectId, { tab: "resources" }));
      const handle = button("Move Staging");
      yield* play.focus(handle);
      yield* play.click(handle);
      yield* play.keydown(handle, "ArrowDown");
      yield* play.keydown(handle, "Escape");
      assert.deepEqual(sent, []);
      yield* play.click(handle);
      yield* play.keydown(handle, "ArrowDown");
      yield* play.click(handle);
      yield* TestHost.settle;
      assert.match(sent, [
        {
          _tag: "OrderServices",
          revision: 3,
          projectId,
          linkIds: references.map((ref) => ref.linkId).toReversed(),
        },
      ]);
      yield* SubscriptionRef.update(withServices, (data) => ({
        ...data,
        projects: data.projects.map((project) => ({
          ...project,
          revision: 4,
          references: references.toReversed(),
        })),
      }));
      yield* TestHost.settle;
      yield* play.expect(handle).toBeFocused();
      yield* play.click(handle);
      yield* SubscriptionRef.update(withServices, (data) => ({
        ...data,
        projects: data.projects.map((project) => ({ ...project, revision: 5, references })),
      }));
      yield* TestHost.settle;
      yield* play.expect(handle).toBeFocused();
      yield* play.click(handle);
      yield* TestHost.settle;
      assert.equal(sent.length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
