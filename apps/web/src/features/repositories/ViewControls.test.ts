import { Deferred, Effect, Layer, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, isMatch, test } from "ubqtest";

import { HubRequestFailed, WriteRejected } from "#/rpc/Hub.ts";
import { playWithToasts } from "#/ui/testToasts.ts";
import { githubClone } from "@fleetfrog/protocol/domain/github";
import { defaultGridColumns } from "@fleetfrog/protocol/domain/preferences";
import {
  defaultRepositoryLayout,
  RepositoryGroupId,
} from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { checkout, fleet, machine, repository } from "../actions/testActionTargets.ts";
import { renamedRepositories } from "./renamedRepositories.ts";
import { CurrentLayout, RepositoryLayoutService } from "./RepositoryLayoutService.ts";
import { ViewControls } from "./ViewControls.ts";

import type { RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

const layout = defaultRepositoryLayout;
const apply = HtmlLocator.role("button", { name: "Apply" });

const props = {
  machines: fleet.machines,
  columns: defaultGridColumns,
  repositories: [repository],
  layout,
  archived: 0,
  trashed: 0,
};

const trigger = HtmlLocator.role("button", { name: "View options" });
const nameRadio = HtmlLocator.role("radio", { name: /^Name/ });
const updatedRadio = HtmlLocator.role("radio", { name: /^Recently updated/ });
const attentionRadio = HtmlLocator.role("radio", { name: /^Needs attention/ });
const groupByOwner = HtmlLocator.role("switch", { name: "Group by owner" });
const groups = HtmlLocator.role("tab", { name: "Groups" });
const newGroup = HtmlLocator.role("button", { name: "New group" });
const dialog = HtmlLocator.role("dialog", { name: "View options" });

function testLayer(
  changes: RepositoryLayout[],
  failure: () => string | null = () => null,
  initial: RepositoryLayout = layout,
  wait = Effect.void,
) {
  let current = initial;

  return Layer.mergeAll(
    CurrentLayout.toLayer(() => Stream.make(layout).pipe(Stream.concat(Stream.never))),
    Layer.mock(RepositoryLayoutService, {
      change: (update) =>
        Effect.gen(function* () {
          const updated = update(current);

          if (updated instanceof WriteRejected) {
            return yield* updated;
          }

          const error = failure();

          if (error !== null) {
            return yield* new HubRequestFailed({ message: error });
          }

          yield* wait;
          current = updated;
          changes.push(updated);

          return undefined;
        }),
    }),
  ).pipe(Layer.provideMerge(TestHost.layer()));
}

test(
  "the dialog exposes sort and grouping and drops edits on Escape",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, props);

      yield* play.click(trigger);
      yield* play.expect(nameRadio).toExist();
      yield* play.expect(Locator.text("Sort by")).toExist();
      yield* play.expect(Locator.text("Recently updated")).toExist();
      yield* play.expect(Locator.text("Newest commit on any machine first")).toExist();
      yield* play.expect(Locator.text("Needs attention")).toExist();
      yield* play.expect(Locator.text("Problems, then changes, then out of sync")).toExist();
      assert.equal(HtmlLocator.checked(play.root.get(nameRadio)), true);
      assert.equal(HtmlLocator.checked(play.root.get(updatedRadio)), false);
      yield* play.click(updatedRadio);

      const { host } = yield* TestHost.TestHost;

      yield* play.expect(groups).toExist();
      yield* play.expect(groupByOwner).toExist();
      const describedBy = play.root.get(groupByOwner).attrs?.["aria-describedby"];
      assert(describedBy);
      assert.equal(
        Locator.textOf(play.root.get(Locator.attr("id", describedBy))),
        "A section for each user or organisation, after your own groups",
      );

      const menu = host
        .mounts()
        .find(({ mount }) => isMatch(mount.args, { open: true, initialFocus: true }));

      assert(menu);
      menu.answer({ _tag: "PressedEscape" });
      yield* TestHost.settle;
      yield* play.expect(groupByOwner).toBeAbsent();
      yield* play.click(trigger);
      assert.equal(HtmlLocator.checked(play.root.get(nameRadio)), true);
    }).pipe(Effect.provide(testLayer([]))),
  ),
);

test(
  "on a phone the session choice in View options waits for Apply",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, { ...props, sessions: false });

      yield* play.click(trigger);
      yield* play.click(HtmlLocator.role("radio", { name: "Sessions" }));
      assert.deepEqual(play.root.emitted, []);
      yield* play.click(apply);
      assert.deepEqual(play.root.emitted, [
        { _tag: "Applied", sessions: true, columns: defaultGridColumns },
      ]);
    }).pipe(Effect.provide(testLayer([]))),
  ),
);

test(
  "Preview and Apply keep a newer sort from another tab when only grouping changed",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, {
        ...props,
        layout: { ...layout, sort: "updated" },
      });

      yield* play.click(trigger);
      yield* play.click(groupByOwner);
      play.root.setProps(props);
      yield* TestHost.settle;
      yield* play.click(HtmlLocator.role("button", { name: "Preview" }));
      assert.match(play.root.emitted[0], {
        _tag: "Previewed",
        preview: { sort: "name", groupByOwner: true },
      });
      yield* play.click(HtmlLocator.role("button", { name: "Back to options" }));
      yield* play.click(apply);
      assert.deepEqual(changes, [{ ...layout, groupByOwner: true }]);
    }).pipe(Effect.provide(testLayer(changes)));
  }),
);

test(
  "only Apply commits the chosen sort order",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, props);

      yield* play.click(trigger);
      yield* play.click(updatedRadio);
      assert.deepEqual(changes, []);
      yield* play.click(apply);
      yield* play.expect(updatedRadio).toBeAbsent();
      assert.deepEqual(changes, [{ ...layout, sort: "updated" }]);

      play.root.setProps({
        ...props,
        layout: { ...layout, sort: "updated" },
        archived: 0,
        trashed: 0,
      });
      yield* play.click(trigger);
      assert.equal(HtmlLocator.checked(play.root.get(updatedRadio)), true);
    }).pipe(Effect.provide(testLayer(changes)));
  }),
);

test(
  "Preview and Cancel leave the layout intact, Apply saves both settings together",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, props);
      const button = (name: string) => HtmlLocator.role("button", { name });
      yield* play.click(trigger);
      yield* play.click(groupByOwner);
      yield* play.click(updatedRadio);
      yield* play.click(button("Hide all"));
      yield* play.click(button("Preview"));
      assert.deepEqual(play.root.emitted, [
        {
          _tag: "Previewed",
          preview: {
            groupByOwner: true,
            sort: "updated",
            sessions: false,
            columns: { columnOrder: [], hiddenColumns: fleet.machines.map((m) => m.id) },
          },
        },
      ]);
      yield* play.click(button("Back to options"));
      yield* play.click(button("Cancel"));
      assert.deepEqual(changes, []);
      yield* play.click(trigger);
      assert.equal(HtmlLocator.checked(play.root.get(groupByOwner)), false);
      yield* play.click(groupByOwner);
      yield* play.click(updatedRadio);
      yield* play.click(apply);
      assert.deepEqual(changes, [{ ...layout, groupByOwner: true, sort: "updated" }]);
    }).pipe(Effect.provide(testLayer(changes)));
  }),
);
test(
  "a failed layout change shows the supplied error and clears it on the next change",
  testEffect(() => {
    const errors = ["Check your connection", "You switched accounts before this change was saved."];

    const changes: RepositoryLayout[] = [];
    let attempt = 0;

    return Effect.gen(function* () {
      const play = yield* playWithToasts((h) => ViewControls(h, { props }));

      yield* play.click(trigger);
      yield* play.click(attentionRadio);
      yield* play.click(apply);
      yield* play.expect(attentionRadio).toBeAbsent();
      yield* play.expect(Locator.text("Check your connection")).toExist();

      yield* play.click(trigger);
      yield* play.click(groupByOwner);
      yield* play.click(apply);
      yield* play
        .expect(Locator.text("You switched accounts before this change was saved."))
        .toExist();
      assert.equal(play.root.query(Locator.text("Check your connection")), undefined);
      assert.deepEqual(changes, []);
    }).pipe(
      Effect.provide(
        testLayer(changes, () => {
          const error = errors[attempt];
          attempt += 1;

          return error ?? null;
        }),
      ),
    );
  }),
);

test(
  "creating a group from View options saves it and returns focus to the view button",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, props);

      yield* play.click(trigger);
      yield* play.click(groups);
      yield* play.click(newGroup);
      yield* play.expect(dialog).toExist();
      yield* play.expect(groupByOwner).toBeAbsent();
      yield* play.type(HtmlLocator.role("textbox", { name: "Name" }), " Work ");
      yield* play.click(HtmlLocator.role("checkbox", { name: /shop/ }));
      yield* play.click(apply);
      yield* play.expect(dialog).toBeAbsent();

      assert.equal(changes.length, 1);
      const [updated] = changes;
      assert(updated);
      assert.equal(updated.groups.length, 1);
      const [created] = updated.groups;
      assert(created);
      assert.equal(created.name, "Work");
      assert.deepEqual(created.repositories, [repository.key]);
      yield* play.expect(trigger).toBeFocused();
    }).pipe(Effect.provide(testLayer(changes)));
  }),
);

test(
  "Preview keeps group edits local and Apply saves the edited group and display options together",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, props);
      const button = (name: string) => HtmlLocator.role("button", { name });
      const field = HtmlLocator.role("textbox", { name: "Name" });
      yield* play.click(trigger);
      yield* play.click(updatedRadio);
      yield* play.click(groups);
      yield* play.click(newGroup);
      yield* play.type(field, "Work");
      yield* play.click(HtmlLocator.role("checkbox", { name: /shop/ }));
      yield* play.click(button("Preview"));
      assert.match(play.root.emitted[0], {
        _tag: "Previewed",
        preview: { sort: "updated", groups: [{ name: "Work", repositories: [repository.key] }] },
      });
      assert.deepEqual(changes, []);
      yield* play.click(button("Back to options"));
      yield* play.click(button("Edit Work"));
      yield* play.type(field, "Client work");
      yield* play.click(apply);
      assert.equal(changes.length, 1);
      assert.match(changes[0], {
        sort: "updated",
        groups: [{ name: "Client work", repositories: [repository.key] }],
      });
    }).pipe(Effect.provide(testLayer(changes)));
  }),
);

test(
  "applying a group and hiding a machine keeps a new order received while saving the group",
  testEffect(() =>
    Effect.gen(function* () {
      const saved = yield* Deferred.make<void>();

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(ViewControls, props);
        yield* play.click(trigger);
        yield* play.click(HtmlLocator.role("checkbox", { name: "studio" }));
        yield* play.click(groups);
        yield* play.click(newGroup);
        yield* play.type(HtmlLocator.role("textbox", { name: "Name" }), "Work");
        yield* play.click(apply);
        assert.deepEqual(play.root.emitted, []);
        play.root.setProps({
          ...props,
          columns: { ...defaultGridColumns, columnOrder: [machine.id] },
        });
        yield* TestHost.settle;
        yield* Deferred.succeed(saved, undefined);
        yield* TestHost.settle;
        assert.match(play.root.emitted[0], {
          _tag: "Applied",
          columns: { columnOrder: [machine.id], hiddenColumns: [machine.id] },
        });
      }).pipe(Effect.provide(testLayer([], undefined, layout, Deferred.await(saved))));
    }),
  ),
);

const work = {
  id: RepositoryGroupId.make("51580867-1388-4421-ba2b-c5a98abc0000"),
  name: "Work",
  repositories: [repository.key],
};

const tools = {
  id: RepositoryGroupId.make("51580867-1388-4421-ba2b-c5a98abc0001"),
  name: "Tools",
  repositories: [],
};

const grouped = { ...layout, groups: [work, tools] };

test(
  "undoing a move restores the previous group while unchecking the owner removes membership",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, { ...props, layout: grouped });
      const shop = HtmlLocator.role("checkbox", { name: /shop/ });
      yield* play.click(trigger);
      yield* play.click(groups);
      yield* play.click(HtmlLocator.role("button", { name: "Edit Tools" }));
      yield* play.click(shop);
      yield* play.click(shop);
      yield* play.click(apply);
      assert.deepEqual(changes, []);
      yield* play.click(trigger);
      yield* play.click(groups);
      yield* play.click(HtmlLocator.role("button", { name: "Edit Work" }));
      yield* play.click(shop);
      yield* play.click(HtmlLocator.role("button", { name: "Edit Tools" }));
      yield* play.click(shop);
      yield* play.click(shop);
      yield* play.click(apply);
      assert.deepEqual(changes, [{ ...layout, groups: [{ ...work, repositories: [] }, tools] }]);
    }).pipe(Effect.provide(testLayer(changes, undefined, grouped)));
  }),
);

test(
  "Preview and Apply keep a duplicate-name error on the renamed group",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, { ...props, layout: grouped });
      const name = HtmlLocator.role("textbox", { name: "Name" });
      yield* play.click(trigger);
      yield* play.click(groups);
      yield* play.click(HtmlLocator.role("button", { name: "Edit Work" }));
      yield* play.type(name, " tools ");

      for (const action of [HtmlLocator.role("button", { name: "Preview" }), apply]) {
        yield* play.click(action);
        yield* play.expect(name).toBeFocused();
        assert.equal(HtmlLocator.value(play.root.get(name)), " tools ");
      }

      yield* play.type(name, "Client");
      yield* play.click(apply);
      assert.deepEqual(changes, [{ ...layout, groups: [{ ...work, name: "Client" }, tools] }]);
    }).pipe(Effect.provide(testLayer(changes, undefined, grouped)));
  }),
);

test(
  "a duplicate name from another tab is visible after deleting the selected group",
  testEffect(() =>
    Effect.gen(function* () {
      const group = {
        id: RepositoryGroupId.make("51580867-1388-4421-ba2b-c5a98abc0000"),
        name: "Work",
        repositories: [],
      };

      const play = yield* HtmlPlay.make(ViewControls, {
        ...props,
        layout: { ...layout, groups: [group] },
      });

      yield* play.click(trigger);
      yield* play.click(groups);
      yield* play.click(newGroup);
      yield* play.type(HtmlLocator.role("textbox", { name: "Name" }), "Client");
      yield* play.click(HtmlLocator.role("button", { name: "Edit Work" }));
      yield* play.click(HtmlLocator.role("button", { name: "Delete group" }));
      yield* play.click(apply);
      assert(play.root.query(Locator.text("already have a group")));
      assert.deepEqual(play.root.emitted, []);
    }).pipe(
      Effect.provide(
        Layer.mock(RepositoryLayoutService, {
          change: () => Effect.fail(new WriteRejected("DuplicateName")),
        }).pipe(Layer.provideMerge(TestHost.layer())),
      ),
    ),
  ),
);

test(
  "Escape closes the new group dialog and returns focus to the view button",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, props);

      yield* play.click(trigger);
      yield* play.click(groups);
      yield* play.click(newGroup);
      yield* play.expect(dialog).toExist();

      const { host } = yield* TestHost.TestHost;

      const groupDialog = host
        .mounts()
        .find(({ mount }) => isMatch(mount.args, { open: true, initialFocus: true }));

      assert(groupDialog);
      groupDialog.answer({ _tag: "PressedEscape" });
      yield* TestHost.settle;
      yield* play.expect(dialog).toBeAbsent();
      yield* play.expect(trigger).toBeFocused();
    }).pipe(Effect.provide(testLayer([]))),
  ),
);

test(
  "switching between Display and Groups keeps both drafts in one dialog",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, props);

      yield* play.click(trigger);
      yield* play.click(groupByOwner);
      yield* play.click(groups);
      yield* play.click(newGroup);
      yield* play.expect(dialog).toExist();
      yield* play.expect(groupByOwner).toBeAbsent();
      const field = HtmlLocator.role("textbox", { name: "Name" });
      yield* play.type(field, "Work");
      yield* play.click(HtmlLocator.role("tab", { name: "Display" }));
      assert.equal(HtmlLocator.checked(play.root.get(groupByOwner)), true);
      yield* play.click(groups);
      assert.equal(HtmlLocator.value(play.root.get(field)), "Work");
    }).pipe(Effect.provide(testLayer([]))),
  ),
);

for (const combined of [true, false]) {
  test(
    `the group picker keeps its original names when GitHub ${combined ? "disappears" : "recovers"}`,
    testEffect(() => {
      const changes: RepositoryLayout[] = [];

      return Effect.gen(function* () {
        const old = githubClone("acme/store").repository;

        const reading = {
          onlyOwn: false,
          pullRequests: [],
          readAt: machine.pairedAt,
          repositoryId: "shop",
        };

        const repos = [
          { ...repository, github: { ...reading, key: repository.key } },
          {
            ...old,
            github: { ...reading, key: old.key, renamedTo: "acme/shop" },
            checkouts: [
              { machineId: machine.id, checkout: { ...checkout, identity: old.identity } },
            ],
          },
        ];

        const grid = renamedRepositories({ ...fleet, repositories: repos }, layout);

        const play = yield* HtmlPlay.make(ViewControls, {
          ...props,
          repositories: combined ? grid.repositories : repos,
        });

        yield* play.click(trigger);
        yield* play.click(groups);
        yield* play.click(newGroup);
        yield* play.type(HtmlLocator.role("textbox", { name: "Name" }), "Work");
        play.root.setProps({ ...props, repositories: combined ? repos : grid.repositories });
        const previous = HtmlLocator.role("checkbox", { name: /store/ });

        if (combined) {
          yield* play.expect(previous).toBeAbsent();
        } else {
          yield* play.expect(previous).toExist();
        }

        yield* play.click(HtmlLocator.role("checkbox", { name: /shop/ }));
        yield* play.click(apply);
        assert.deepEqual(
          changes[0]?.groups[0]?.repositories,
          combined ? [repository.key, old.key] : [repository.key],
        );
      }).pipe(Effect.provide(testLayer(changes)));
    }),
  );
}
