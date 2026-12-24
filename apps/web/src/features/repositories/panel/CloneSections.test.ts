import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { HubRequestFailed } from "#/rpc/Hub.ts";
import { RunId } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { StartBatch, startBatch } from "../../actions/StartBatch.ts";
import { fleet, machine, repository } from "../../actions/testActionTargets.ts";
import { CloneForm, CloneSections } from "./CloneSections.ts";

const mini = {
  ...machine,
  id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000000"),
  customName: "mini",
  lastDiscoveryAt: machine.pairedAt,
};

const props = { fleet: { ...fleet, machines: [machine, mini] }, repository, machine: mini };
test("a missing checkout names its holders and distinguishes no remote from an offline machine", () => {
  const scene = HtmlScene.start(CloneSections, props);
  assert(scene.query(Locator.text("It's on studio.")));
  assert(scene.query(Locator.text("nothing to clone")));

  const offline = HtmlScene.start(CloneSections, {
    ...props,
    machine: { ...mini, connection: { _tag: "Offline", lastSeenAt: null } },
  });

  assert(offline.query(Locator.text("at its last scan")));
  assert(offline.query(Locator.text("offline")));
});
test("retrying a failed clone focuses an invalid destination and sends the edited path to the selected machine", () => {
  const scene = HtmlScene.start(CloneForm, {
    ...props,
    source: "https://github.com/acme/shop",
    lastFailure: {
      runId: RunId.make("cccccccc-0000-4000-8000-000000000000"),
      reason: "Access denied",
    },
  });

  const name = HtmlLocator.role("textbox", { name: /New folder/ });
  const submit = HtmlLocator.role("button", { name: "Clone again" });
  assert(scene.query(Locator.text("Access denied")));
  scene.type(name, " ").click(submit);
  assert.equal(scene.get(name).attrs?.["aria-invalid"], "true");
  scene
    .resolve(HtmlCommand.Focus, { found: true })
    .change(HtmlLocator.role("combobox"), { value: "/src" })
    .type(name, "copy")
    .click(submit)
    .expectExact(
      startBatch({
        _tag: "Clone",
        repositoryKey: repository.key,
        targets: [{ machineId: mini.id, destination: "/src/copy" }],
      }),
    )
    .fail(StartBatch, new HubRequestFailed({ message: "Folder exists" }));
  assert(scene.query(Locator.text("Folder exists")));
});

test("a clone form follows the machine's only repository folder when it changes", () => {
  const cloneInto = (path: string) => ({
    ...props,
    machine: {
      ...mini,
      discoveryRoots: mini.discoveryRoots.slice(0, 1).map((root) => ({ ...root, path })),
    },
    source: "https://github.com/acme/shop",
    lastFailure: null,
  });

  const submit = HtmlLocator.role("button", { name: "Clone to mini" });
  const replacement = HtmlLocator.role("button", { name: "Use /code" });
  const scene = HtmlScene.start(CloneForm, cloneInto("/work")).props(cloneInto("/code"));
  const name = HtmlLocator.role("textbox", { name: "New folder inside /code" });
  assert(scene.query(name));
  assert.equal(scene.query(replacement), undefined);

  scene.type(name, "copy").props(cloneInto("/projects")).click(submit);
  scene.resolve(HtmlCommand.Focus, { found: true });
  scene.props(cloneInto("/code"));
  assert.equal(scene.get(name).attrs?.["aria-invalid"], undefined);
  scene.props(cloneInto("/projects"));
  scene.click(HtmlLocator.role("button", { name: "Use /projects" }));
  scene.resolve(HtmlCommand.Focus, { found: true });
  scene.click(submit).expectExact(
    startBatch({
      _tag: "Clone",
      repositoryKey: repository.key,
      targets: [{ machineId: mini.id, destination: "/projects/copy" }],
    }),
  );
});
