import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { HubRequestFailed } from "#/rpc/Hub.ts";
import { BatchId } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { ActionEvents } from "./ActionForm.ts";
import { CloneDialog } from "./CloneDialog.ts";
import { StartBatch, startBatch } from "./StartBatch.ts";
import { checkout, fleet, machine, repository } from "./testActionTargets.ts";

const clone = HtmlLocator.role("button", { name: "Clone" });

const other = {
  ...machine,
  id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000000"),
  customName: "mini",
};

const mini = HtmlLocator.role("checkbox", { name: "mini" });
const name = HtmlLocator.role("textbox", { name: /New folder/ });

test("the first GitHub copy can go to several machines without an existing checkout", () => {
  const scene = HtmlScene.start(CloneDialog, {
    fleet: { ...fleet, repositories: [], machines: [machine, other] },
    repository: "github",
  });

  const input = HtmlLocator.role("textbox", { name: "GitHub repository" });

  for (const value of [
    "owner",
    "https://other.test/acme/shop",
    "owner/repo/tree/main",
    "https://user@github.com/acme/shop",
  ]) {
    scene.type(input, value);
    assert.equal(scene.query(mini), undefined);
    assert.equal(scene.get(clone).attrs?.disabled, "");
  }

  scene.type(input, "https://github.com/Acme/Books.git");
  assert.equal(scene.get(clone).attrs?.disabled, "");
  scene.click(mini);
  assert.equal(HtmlLocator.value(scene.get(name)), "Books");
  scene.type(name, "old").type(input, "Acme/Shop");
  assert.equal(HtmlLocator.checked(scene.get(mini)), false);
  scene.click(HtmlLocator.role("checkbox", { name: "studio" })).click(mini);
  scene.click(HtmlLocator.role("button", { name: "Clone to 2 machines" })).expectExact(
    startBatch({
      _tag: "CloneGithub",
      path: "Acme/Shop",
      targets: [
        { machineId: machine.id, destination: "/work/Shop" },
        { machineId: other.id, destination: "/work/Shop" },
      ],
    }),
  );
});

test("a dot-prefixed GitHub repo gets a visible folder without changing the source", () => {
  const scene = HtmlScene.start(CloneDialog, { fleet, repository: "github" });

  scene
    .type(HtmlLocator.role("textbox", { name: "GitHub repository" }), "acme/.github")
    .click(HtmlLocator.role("checkbox", { name: "studio" }));
  assert.equal(HtmlLocator.value(scene.get(name)), "repo.github");
  scene.click(clone).expectExact(
    startBatch({
      _tag: "CloneGithub",
      path: "acme/.github",
      targets: [{ machineId: machine.id, destination: "/work/repo.github" }],
    }),
  );
});

test("an explicit GitHub source still excludes existing copies", () => {
  const scene = HtmlScene.start(CloneDialog, {
    fleet: { ...fleet, machines: [machine, other] },
    repository: "github",
  });

  scene.type(HtmlLocator.role("textbox", { name: "GitHub repository" }), "acme/shop");
  assert.equal(scene.query(HtmlLocator.role("checkbox", { name: "studio" })), undefined);
  assert(scene.query(mini));
});

test("clone excludes machines that already hold the repository and explains offline targets", () => {
  const all = HtmlScene.start(CloneDialog, { fleet, repository });
  assert(all.query(Locator.text("Every paired machine")));
  assert.equal(all.query(clone), undefined);
  all.click(Locator.text("Close", { exact: true })).emitted(ActionEvents.Closed());

  const offline = HtmlScene.start(CloneDialog, {
    fleet: {
      ...fleet,
      machines: [machine, { ...other, connection: { _tag: "Offline", lastSeenAt: null } }],
    },
    repository,
  });

  assert.equal(offline.get(HtmlLocator.role("checkbox", { name: /mini/ })).attrs?.disabled, "");
  assert.equal(offline.query(HtmlLocator.role("checkbox", { name: "studio" })), undefined);
});

test("clone validates the chosen machine and focuses its invalid folder, then retries with the edited destination", () => {
  const scene = HtmlScene.start(CloneDialog, {
    fleet: { ...fleet, machines: [machine, other] },
    repository,
  });

  scene.click(clone);
  assert(scene.query(Locator.text("Choose at least one machine")));
  scene.click(mini).type(name, " ").click(clone);
  assert(scene.query(Locator.text("Enter a name")));
  assert.equal(scene.get(name).attrs?.["aria-invalid"], "true");
  assert.equal(
    scene.get(name).attrs?.["aria-describedby"],
    scene.get(Locator.text("Enter a name")).attrs?.id,
  );
  assert.match(scene.pending[0]?.command.args, {
    ref: { key: `Destination[destination-${other.id}]` },
  });
  scene.resolve(HtmlCommand.Focus, { found: true });
  scene
    .change(HtmlLocator.role("combobox"), { value: "/src" })
    .type(name, "copy")
    .click(mini)
    .click(mini);
  assert(
    scene.all(Locator.attr("aria-hidden", "true")).some((node) => Locator.textOf(node) === "/src"),
  );
  assert.equal(HtmlLocator.value(scene.get(name)), "copy");
  scene
    .click(clone)
    .expectExact(
      startBatch({
        _tag: "Clone",
        repositoryKey: repository.key,
        targets: [{ machineId: other.id, destination: "/src/copy" }],
      }),
    )
    .fail(StartBatch, new HubRequestFailed({ message: "No clone source" }));
  assert(scene.query(Locator.text("No clone source")));
  const batchId = BatchId.make("aaaaaaaa-0000-4000-8000-000000000009");
  scene.click(clone).resolve(StartBatch, batchId).emitted(ActionEvents.Started({ batchId }));
});

const laptop = {
  ...machine,
  id: MachineId.make("cccccccc-0000-4000-8000-000000000000"),
  customName: "laptop",
  discoveryRoots: [{ path: "/code", status: "Folder" }],
} as const;

test("clone keeps destinations separate and submits only the chosen machines", () => {
  const scene = HtmlScene.start(CloneDialog, {
    fleet: { ...fleet, machines: [machine, other, laptop] },
    repository,
  });

  scene
    .click(mini)
    .type(name, "first")
    .click(HtmlLocator.role("checkbox", { name: "laptop" }));
  const second = HtmlLocator.role("textbox", { name: "New folder inside /code" });
  assert.equal(HtmlLocator.value(scene.get(second)), "shop");
  assert.equal(scene.get(second).attrs?.["aria-describedby"], undefined);
  scene
    .type(second, "second")
    .click(HtmlLocator.role("button", { name: "Clone to 2 machines" }))
    .expectExact(
      startBatch({
        _tag: "Clone",
        repositoryKey: repository.key,
        targets: [
          { machineId: other.id, destination: "/work/first" },
          { machineId: laptop.id, destination: "/code/second" },
        ],
      }),
    );
});

test("clone counts and submits only the destinations still available after a scan", () => {
  const machines = [machine, other, laptop];
  const scene = HtmlScene.start(CloneDialog, { fleet: { ...fleet, machines }, repository });
  scene
    .click(mini)
    .type(name, "copy")
    .click(HtmlLocator.role("checkbox", { name: "laptop" }));
  const multiple = HtmlLocator.role("button", { name: "Clone to 2 machines" });
  assert(scene.query(multiple));

  const scanned = {
    ...repository,
    checkouts: [...repository.checkouts, { machineId: laptop.id, checkout }],
  };

  scene.props({ fleet: { ...fleet, machines, repositories: [scanned] }, repository: scanned });
  assert.equal(scene.query(multiple), undefined);
  scene.click(clone).expectExact(
    startBatch({
      _tag: "Clone",
      repositoryKey: repository.key,
      targets: [{ machineId: other.id, destination: "/work/copy" }],
    }),
  );
});

test("an offline machine keeps its destination editable but stays out of the clone batch", () => {
  const scene = HtmlScene.start(CloneDialog, {
    fleet: { ...fleet, machines: [machine, other, laptop] },
    repository,
  });

  scene
    .click(mini)
    .type(name, "copy")
    .click(HtmlLocator.role("checkbox", { name: "laptop" }));
  scene.props({
    fleet: {
      ...fleet,
      machines: [machine, { ...other, connection: { _tag: "Offline", lastSeenAt: null } }, laptop],
    },
    repository,
  });
  const folder = HtmlLocator.role("textbox", { name: "New folder inside /work" });
  assert.equal(HtmlLocator.value(scene.get(folder)), "copy");
  scene
    .type(folder, "draft")
    .click(clone)
    .expectExact(
      startBatch({
        _tag: "Clone",
        repositoryKey: repository.key,
        targets: [{ machineId: laptop.id, destination: "/code/shop" }],
      }),
    );
});

function withFolder(path: string) {
  const target = { ...other, discoveryRoots: [{ path, status: "Folder" }] } as const;

  return { fleet: { ...fleet, machines: [machine, target] }, repository };
}

test("clone suggests the current repository folder when a machine is selected after a scan", () => {
  const scene = HtmlScene.start(CloneDialog, withFolder("/work"));
  scene.props(withFolder("/code")).click(mini);
  assert(scene.query(HtmlLocator.role("textbox", { name: "New folder inside /code" })));
  scene.click(clone).expectExact(
    startBatch({
      _tag: "Clone",
      repositoryKey: repository.key,
      targets: [{ machineId: other.id, destination: "/code/shop" }],
    }),
  );
});

test("clone keeps an edited name when its repository folder is removed and the user chooses its replacement", () => {
  const scene = HtmlScene.start(CloneDialog, withFolder("/work"));
  scene.click(mini).type(name, "copy").props(withFolder("/code"));
  assert.equal(HtmlLocator.value(scene.get(name)), "copy");
  const replacement = HtmlLocator.role("button", { name: "Use /code" });
  assert(scene.query(replacement));
  scene.click(clone);
  assert(scene.query(Locator.text("Choose a folder inside")));
  scene.resolve(HtmlCommand.Focus, { found: true });
  scene.click(replacement);
  assert.equal(scene.get(name).attrs?.["aria-invalid"], undefined);
  assert.match(scene.pending[0]?.command.args, {
    ref: { key: `Destination[destination-${other.id}]` },
  });
  scene.resolve(HtmlCommand.Focus, { found: true });
  scene.click(clone).expectExact(
    startBatch({
      _tag: "Clone",
      repositoryKey: repository.key,
      targets: [{ machineId: other.id, destination: "/code/copy" }],
    }),
  );
});

test("clone rejects a removed repository folder even if its parent now accepts the path", () => {
  const scene = HtmlScene.start(CloneDialog, withFolder("/work/team"));
  scene.click(mini).type(name, "copy").props(withFolder("/work")).click(clone);
  assert.equal(scene.get(name).attrs?.["aria-invalid"], "true");
  assert(scene.query(Locator.text("Choose another repository folder")));
  scene.resolve(HtmlCommand.Focus, { found: true });
  scene.click(HtmlLocator.role("button", { name: "Use /work" }));
  scene.resolve(HtmlCommand.Focus, { found: true });
  scene.click(clone).expectExact(
    startBatch({
      _tag: "Clone",
      repositoryKey: repository.key,
      targets: [{ machineId: other.id, destination: "/work/copy" }],
    }),
  );
});
