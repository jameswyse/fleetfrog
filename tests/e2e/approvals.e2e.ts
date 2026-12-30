import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect } from "e2e";
import { Schema } from "effect";

import { agentBinary, inheritedEnvironment, owner } from "../../tools/e2e/environment.ts";
import { startIdentityProvider } from "../../tools/e2e/oidc.ts";
import { fixturePaths, git, workingTreeChanges } from "../../tools/e2e/repositories.ts";
import { startSignInClient } from "../../tools/e2e/signInClient.ts";
import { button, createOwnerTest, testOwner } from "./testOwner.ts";

import type { Browser } from "@e2e-dev/web";
import type { Screen } from "e2e";

const Copies = Schema.Struct({
  revision: Schema.String,
  current: Schema.Array(
    Schema.Struct({
      machineId: Schema.String,
      path: Schema.String,
      repositoryKey: Schema.String,
    }),
  ),
});

const Receipt = Schema.Struct({
  applied: Schema.Literal("ApprovalRequested"),
  result: Schema.Struct({ requestId: Schema.String, link: Schema.String }),
});

const State = Schema.Struct({
  current: Schema.Array(Schema.Struct({ state: Schema.String })),
});

async function connectClient({ url }: { url: string }, browser: Browser, screen: Screen) {
  const client = await startSignInClient(`${url}/mcp`, "Orchard notebook");
  await browser.goto(await client.requestSignIn());
  await screen.getByRole("checkbox", { name: "Allow repo and machine actions" }).check();
  await screen.getByRole("checkbox", { name: "Allow changing settings" }).check();
  await button(screen, "Allow access").click();
  await expect(screen.getByText("The client got its answer.")).toBeVisible();
  await client.finishSignIn();

  return client;
}

testOwner(
  "[deterministic] a client's discard runs only once its owner has reviewed and approved it",
  async ({ fleet, browser, screen }) => {
    const client = await connectClient(fleet, browser, screen);

    try {
      const { dirty } = fixturePaths(fleet.directory);
      const before = workingTreeChanges(dirty);

      const ask = async () => {
        const all = Schema.decodeUnknownSync(Copies)(
          await client.call("actions-list", { area: "fetch", target: "all" }),
        );

        const copy = all.current.find((item) => item.path === dirty);

        if (!copy) {
          throw new Error("The checkout with changes is missing.");
        }

        const target = copy.repositoryKey;

        const { revision } = Schema.decodeUnknownSync(Copies)(
          await client.call("actions-list", { area: "discard", target }),
        );

        const { result } = Schema.decodeUnknownSync(Receipt)(
          await client.call("actions-run", {
            action: "Discard",
            revision,
            input: {
              target,
              machineId: copy.machineId,
              path: copy.path,
              reason: "Start again from the last commit.",
            },
          }),
        );

        return result;
      };

      const stateOf = async (requestId: string) =>
        Schema.decodeUnknownSync(State)(
          await client.call("actions-list", { area: "requests", target: requestId }),
        ).current[0]?.state;

      const declined = await ask();
      expect(workingTreeChanges(dirty)).toBe(before);
      await browser.goto(declined.link);
      await expect(screen.getByText("1 file will be discarded")).toBeVisible();
      await expect(screen.getByText("Start again from the last commit.")).toBeVisible();
      await button(screen, "Decline").click();
      await expect(screen.getByRole("heading", { name: "Request declined" })).toBeVisible();
      expect(await stateOf(declined.requestId)).toBe("Declined");
      expect(workingTreeChanges(dirty)).toBe(before);

      const { requestId, link } = await ask();
      await browser.goto(link);
      await expect(screen.getByText("1 file will be discarded")).toBeVisible();
      writeFileSync(path.join(dirty, "notes.txt"), "Written after the client asked\n");
      await button(screen, "Show what changed").click({ timeout: 30_000 });
      await expect(screen.getByText("2 files will be discarded")).toBeVisible();
      await expect(screen.getByText(/1 file is new since Orchard notebook asked/)).toBeVisible();
      await button(screen, "Approve and discard").click();
      await expect(screen.getByText("The changes are in the Trash")).toBeVisible();
      expect(workingTreeChanges(dirty)).toBe("");
      expect(await stateOf(requestId)).toBe("Done");
    } finally {
      await client.close();
    }
  },
);

const Inspectable = Schema.Struct({
  revision: Schema.String,
  current: Schema.Array(Schema.Struct({ machineId: Schema.String, path: Schema.String })),
});

const Started = Schema.Struct({ result: Schema.Struct({ inspectionId: Schema.String }) });
const Inspected = Schema.Struct({ current: Schema.Struct({ state: Schema.String }) });
const Page = Schema.Struct({ revision: Schema.String });

const Trashed = Schema.Struct({
  revision: Schema.String,
  current: Schema.Array(
    Schema.Struct({
      machineId: Schema.String,
      name: Schema.String,
      item: Schema.TaggedStruct("Checkout", { id: Schema.String }),
    }),
  ),
});

function copyAt<Copy extends { path: string }>(
  { current }: { current: ReadonlyArray<Copy> },
  folder: string,
) {
  const copy = current.find((item) => item.path === folder);

  if (!copy) {
    throw new Error(`The hub doesn't list ${folder}.`);
  }

  return copy;
}

const testDeletions = createOwnerTest((directory) => {
  const { clean, dirty, removableWorktree } = fixturePaths(directory);
  writeFileSync(path.join(clean, "ignored.txt"), "Only on this machine\n");
  git(dirty, "worktree", "add", removableWorktree, "feature/e2e");
  writeFileSync(path.join(removableWorktree, "README.md"), "Worktree changes\n");
  writeFileSync(path.join(removableWorktree, "ignored.txt"), "Ignored in the worktree\n");
});

testDeletions(
  "[deterministic] a client's permanent deletions run only once its owner has reviewed and approved them",
  async ({ fleet, browser, screen }) => {
    const client = await connectClient(fleet, browser, screen);
    const { clean, clone, dirty, removableWorktree } = fixturePaths(fleet.directory);

    const inspect = async (checkout: string, folder: string) => {
      const all = Schema.decodeUnknownSync(Copies)(
        await client.call("actions-list", { area: "fetch", target: "all" }),
      );

      const target = copyAt(all, checkout).repositoryKey;

      const copies = Schema.decodeUnknownSync(Inspectable)(
        await client.call("actions-list", { area: "inspect", target }),
      );

      const { machineId } = copyAt(copies, folder);

      const { result } = Schema.decodeUnknownSync(Started)(
        await client.call("actions-run", {
          action: "Inspect",
          revision: copies.revision,
          input: { target, machineId, path: folder },
        }),
      );

      await expect
        .poll(
          async () =>
            Schema.decodeUnknownSync(Inspected)(
              await client.call("actions-list", {
                area: "inspection",
                target: result.inspectionId,
              }),
            ).current.state,
        )
        .toBe("Checked");

      return result.inspectionId;
    };

    const act = async (area: string, action: string, inspectionId: string) => {
      const { revision } = Schema.decodeUnknownSync(Page)(
        await client.call("actions-list", { area, target: inspectionId }),
      );

      return client.call("actions-run", { action, revision, input: { inspectionId } });
    };

    const linkIn = (receipt: unknown) => Schema.decodeUnknownSync(Receipt)(receipt).result.link;

    try {
      const worktree = await inspect(dirty, removableWorktree);
      const removal = linkIn(await act("remove-worktree", "RemoveWorktree", worktree));
      await browser.goto(removal);
      const lost = screen.getByRole("region", { name: "What would be lost" });
      const saved = screen.getByRole("region", { name: "Changes you can get back" });
      await expect(lost.getByText("ignored.txt")).toBeVisible({ timeout: 30_000 });
      await expect(saved.getByText("README.md")).toBeVisible();
      writeFileSync(path.join(removableWorktree, "notes.txt"), "Written after the page opened\n");
      await button(screen, "Show what changed").click({ timeout: 30_000 });
      await expect(saved.getByText("notes.txt")).toBeVisible();
      expect(existsSync(removableWorktree)).toBe(true);
      await button(screen, "Remove worktree").click();
      await expect(screen.getByText("Removed, and its changes are in a new stash")).toBeVisible();
      expect(existsSync(removableWorktree)).toBe(false);

      expect(
        git(dirty, "stash", "show", "--include-untracked", "--name-only", "stash@{0}").split("\n"),
      ).toEqual(["README.md", "notes.txt"]);

      expect(git(dirty, "branch", "--list", "feature/e2e")).toContain("feature/e2e");

      const copy = await inspect(clean, clean);
      const deletion = linkIn(await act("delete-copy", "DeleteCopy", copy));
      await browser.goto(deletion);
      await expect(lost.getByText("ignored.txt")).toBeVisible({ timeout: 30_000 });
      await expect(screen.getByText(/It has no remote/)).toBeVisible();
      expect(existsSync(clean)).toBe(true);
      await button(screen, "Delete copy").click();
      await expect(screen.getByText("Permanently deleted")).toBeVisible();
      expect(existsSync(clean)).toBe(false);

      await act("trash", "Trash", await inspect(clone, clone));

      const listTrash = async () =>
        Schema.decodeUnknownSync(Trashed)(
          await client.call("actions-list", { area: "empty-trash", target: "all" }),
        );

      await expect
        .poll(async () => {
          const repos = await client.call("actions-list", { area: "empty-trash" });

          return JSON.stringify(repos);
        })
        .toContain("clone-project");

      const { revision, current } = await listTrash();
      expect(current.map(({ name }) => name)).toEqual([clone]);

      const emptying = linkIn(
        await client.call("actions-run", {
          action: "EmptyTrash",
          revision,
          input: {
            target: "all",
            items: current.map(({ machineId, item }) => ({ machineId, item })),
          },
        }),
      );

      await browser.goto(emptying);

      await expect(
        screen.getByRole("region", { name: "Items to delete" }).getByText(/clone-project/),
      ).toBeVisible();

      await button(screen, "Delete permanently").click();
      await expect(screen.getByText("Permanently deleted")).toBeVisible();

      expect(
        JSON.stringify(await client.call("actions-list", { area: "empty-trash" })),
      ).not.toContain("clone-project");
    } finally {
      await client.close();
    }
  },
);

const Automation = Schema.Struct({
  revision: Schema.String,
  current: Schema.Struct({ emptyTrashDays: Schema.NullOr(Schema.Int) }),
});

const Machines = Schema.Struct({
  current: Schema.Array(Schema.Struct({ machineId: Schema.String, name: Schema.String })),
});

const managed = createOwnerTest((directory) => {
  execFileSync(agentBinary, ["agent", "allow", "management"], {
    env: inheritedEnvironment(
      {
        FLEETFROG_INSTANCE: "dev",
        FLEETFROG_CONFIG_DIR: path.join(directory, "agent-config"),
      },
      directory,
    ),
    stdio: "pipe",
  });
});

managed(
  "[deterministic] a missing session folder stays unconfirmed in Settings and after approval",
  async ({ fleet, browser, screen }) => {
    const client = await connectClient(fleet, browser, screen);

    try {
      const machines = Schema.decodeUnknownSync(Machines)(
        await client.call("actions-list", { area: "remove-machine" }),
      );

      const machine = machines.current.find((entry) => entry.name === "E2E machine");

      if (!machine) {
        throw new Error("The test agent didn't connect.");
      }

      const { machineId } = machine;
      const folder = path.join(fleet.directory, "client");
      const withSpace = folder + " ";

      const problem =
        "Folder not found. Check the path. If the drive is disconnected, run fleetfrog agent deny sessions <folder> on the machine.";

      const page = Schema.decodeUnknownSync(
        Schema.Struct({
          revision: Schema.String,
          current: Schema.Struct({ agent: Schema.Struct({ revision: Schema.String }) }),
        }),
      )(await client.call("actions-list", { area: "machines", target: machineId }));

      const receipt = Schema.decodeUnknownSync(Receipt)(
        await client.call("actions-run", {
          action: "ChangeAgent",
          revision: page.revision,
          input: {
            machineId,
            revision: page.current.agent.revision,
            operation: { _tag: "Exclude", path: withSpace },
          },
        }),
      );

      await browser.goto(receipt.result.link);
      await button(screen, "Approve").click();
      await expect(screen.getByText(problem)).toBeVisible();
      await expect(
        screen.getByRole("heading", { name: "Check agent settings on E2E machine" }),
      ).toBeVisible();

      await browser.goto(fleet.url + "/settings/agents?machine=" + machineId);
      await button(screen, "Folders").click();
      const input = screen.getByRole("textbox", { name: "Folder to exclude" });

      const exclude = async () => {
        await button(screen, "Exclude folder").click();
        await button(screen, "Exclude folder").nth(1).click();
      };

      mkdirSync(folder);
      await input.fill(withSpace);
      await exclude();
      await expect(screen.getByRole("alert")).toContainText("E2E machine · " + problem);
      await expect(input).toHaveValue(withSpace);

      mkdirSync(withSpace);
      await exclude();
      await expect(screen.getByText("Updated E2E machine.")).toBeVisible();
      await button(screen, "Folders").click();
      await expect(screen.getByText(folder + "\\u{20}", { exact: true })).toBeVisible();
      await expect(screen.getByText(folder, { exact: true })).toHaveCount(0);
    } finally {
      await client.close();
    }
  },
);

testOwner(
  "[deterministic] a client can't change automatic emptying or remove a machine until its owner approves",
  async ({ fleet, browser, screen }) => {
    const client = await connectClient(fleet, browser, screen);

    const automation = async () =>
      Schema.decodeUnknownSync(Automation)(
        await client.call("actions-list", { area: "automation" }),
      );

    const machines = async () =>
      Schema.decodeUnknownSync(Machines)(
        await client.call("actions-list", { area: "remove-machine" }),
      ).current;

    const ask = async (action: string, revision: string, input: Record<string, string | number>) =>
      Schema.decodeUnknownSync(Receipt)(
        await client.call("actions-run", { action, revision, input }),
      ).result.link;

    try {
      const { revision } = await automation();
      await browser.goto(await ask("UpdateAutomation", revision, { emptyTrashDays: 7 }));
      await expect(screen.getByText("Nothing is old enough to delete yet")).toBeVisible();
      expect((await automation()).current.emptyTrashDays).toBe(null);
      await button(screen, "Set 7-day retention").click();
      await expect(screen.getByText("The setting is saved")).toBeVisible();
      expect((await automation()).current.emptyTrashDays).toBe(7);

      const before = await machines();
      const [machine] = before;

      if (!machine) {
        throw new Error("The hub lists no machines.");
      }

      const { machineId, name } = machine;

      const page = Schema.decodeUnknownSync(Page)(
        await client.call("actions-list", { area: "remove-machine", target: machineId }),
      );

      await browser.goto(await ask("RemoveMachine", page.revision, { machineId }));

      await expect(
        screen.getByRole("heading", { name: `Remove ${name} from FleetFrog?` }),
      ).toBeVisible();

      expect(await machines()).toEqual(before);
      await button(screen, "Remove machine").click();
      await expect(screen.getByText("Removed from FleetFrog", { exact: true })).toBeVisible();
      expect((await machines()).map((entry) => entry.machineId)).not.toContain(machineId);
    } finally {
      await client.close();
    }
  },
);

testOwner(
  "[deterministic] an editor can ask to delete a record and the owner sees what will replace it",
  async ({ fleet, browser, screen }) => {
    const client = await startSignInClient(fleet.url + "/mcp", "Orchard notebook");

    try {
      await browser.goto(await client.requestSignIn());
      await screen
        .getByRole("checkbox", { name: "Allow editing projects and saving to the Library" })
        .check();
      await button(screen, "Allow access").click();
      await expect(screen.getByText("The client got its answer.")).toBeVisible();
      await client.finishSignIn();

      const project = randomUUID();
      await client.call("projects-create", {
        project,
        commandId: randomUUID(),
        name: "Greenhouse",
      });

      const receipt = Schema.decodeUnknownSync(Schema.Struct({ recordId: Schema.String }));

      const earlier = receipt(
        await client.call("projects-record", {
          project,
          commandId: randomUUID(),
          kind: "decision",
          title: "Use copper",
        }),
      );

      const { recordId } = receipt(
        await client.call("projects-record", {
          project,
          commandId: randomUUID(),
          kind: "decision",
          title: "Use brass",
          replaces: earlier.recordId,
        }),
      );

      const history = Schema.decodeUnknownSync(
        Schema.Struct({
          records: Schema.Array(Schema.Struct({ recordId: Schema.String })),
        }),
      )(await client.call("projects-show", { project, earlier: true }));

      expect(history.records.map((record) => record.recordId).toSorted()).toEqual(
        [earlier.recordId, recordId].toSorted(),
      );

      const { revision } = Schema.decodeUnknownSync(Schema.Struct({ revision: Schema.String }))(
        await client.call("actions-list", { area: "delete-record", target: recordId }),
      );

      const { result } = Schema.decodeUnknownSync(Receipt)(
        await client.call("actions-run", { action: "DeleteRecord", input: { recordId }, revision }),
      );

      await browser.goto(result.link);
      await expect(
        screen.getByRole("heading", { name: /delete the decision .*Use brass/ }),
      ).toBeVisible();
      await expect(screen.getByText(/Use copper/)).toBeVisible();
      await button(screen, "Delete record").click();
      await expect(screen.getByText("Permanently deleted", { exact: true })).toBeVisible();

      const { records } = Schema.decodeUnknownSync(
        Schema.Struct({ records: Schema.Array(Schema.Struct({ recordId: Schema.String })) }),
      )(await client.call("projects-show", { project }));

      expect(records.map((record) => record.recordId)).toEqual([earlier.recordId]);
    } finally {
      await client.close();
    }
  },
);

testOwner(
  "[deterministic] connection credentials and the backup key stay with the person approving",
  async ({ fleet, browser, screen }) => {
    const client = await connectClient(fleet, browser, screen);

    const ask = async (area: string, action: string, input: Schema.JsonObject) => {
      const { revision } = Schema.decodeUnknownSync(Schema.Struct({ revision: Schema.String }))(
        await client.call("actions-list", { area }),
      );

      const { result } = Schema.decodeUnknownSync(Receipt)(
        await client.call("actions-run", { action, revision, input }),
      );

      await browser.goto(result.link);
    };

    try {
      await ask("account", "LinkGithub", { link: true });
      await screen.getByRole("textbox", { name: "GitHub username" }).fill("@gardener");
      await button(screen, "Approve").click();
      await expect(screen.getByText("Settings saved")).toBeVisible();
      await browser.goto(fleet.url + "/account");
      await expect(screen.getByText("@Gardener", { exact: true })).toBeVisible();
      await button(screen, "Remove username").click();
      const username = screen.getByRole("textbox", { name: "GitHub username" });
      await expect(username).toBeFocused();
      await username.fill("gardener");
      await username.press("Enter");
      await expect(screen.getByText("@Gardener", { exact: true })).toBeVisible();
      await expect(button(screen, "Remove username")).toBeFocused();

      await ask("github", "ConnectGithub", { owner: null });
      await expect(
        screen.getByRole("link", { name: "Create a token on GitHub (opens in a new tab)" }),
      ).toBeVisible();
      await screen.getByLabel("Token", { exact: true }).fill("invalid");
      await button(screen, "Approve").click();
      await expect(
        screen.getByText("Check the credential and its permissions, then try again."),
      ).toBeVisible();
      await button(screen, "Decline").click();
      await expect(screen.getByRole("heading", { name: "Request declined" })).toBeVisible();

      await ask("backups", "SetBackupEncryption", { encrypted: true });
      await button(screen, "Review backup key").click();
      await screen
        .getByRole("checkbox", { name: "I've saved this key somewhere other than this hub" })
        .check();
      await button(screen, "Approve and encrypt").click();
      await expect(screen.getByText("Settings saved")).toBeVisible();
      await ask("backups", "ShowBackupKey", { showKey: true });
      await button(screen, "Approve and show key").click();
      await expect(button(screen, "Copy key")).toBeVisible();
      await browser.keyboard.press("Escape");
      await expect(button(screen, "Copy key")).not.toBeVisible();
      const status = await client.call("actions-list", { area: "backups" });
      expect(JSON.stringify(status).includes("AGE-SECRET-KEY")).toBe(false);
    } finally {
      await client.close();
    }
  },
);

testOwner(
  "[deterministic] a new token is available only on the page that issued it",
  async ({ fleet, browser, screen }) => {
    const client = await connectClient(fleet, browser, screen);

    try {
      const { revision } = Schema.decodeUnknownSync(Schema.Struct({ revision: Schema.String }))(
        await client.call("actions-list", { area: "clients" }),
      );

      const { result } = Schema.decodeUnknownSync(Receipt)(
        await client.call("actions-run", {
          action: "CreateToken",
          revision,
          input: {
            label: "Garden planner",
            projects: "all",
            settingsWrite: false,
            fleetActions: false,
          },
        }),
      );

      await browser.goto(result.link);
      await expect(screen.getByText("Garden planner")).toBeVisible();
      await expect(screen.getByText("All, including future projects")).toBeVisible();
      await expect(screen.getByText("Read only")).toBeVisible();
      await button(screen, "Approve").click();
      await expect(button(screen, "Copy token")).toBeVisible();
      await browser.goto(result.link);
      await expect(screen.getByText("You can check the result in Settings.")).toBeVisible();
      await expect(button(screen, "Copy token")).not.toBeVisible();

      const state = Schema.decodeUnknownSync(State)(
        await client.call("actions-list", { area: "requests", target: result.requestId }),
      );

      expect(state.current[0]?.state).toBe("Done");
    } finally {
      await client.close();
    }
  },
);

testOwner(
  "[deterministic] a client turning off Library scripts stops them on a page that just enabled them",
  async ({ fleet, browser, screen }) => {
    const client = await connectClient(fleet, browser, screen);

    try {
      const file = path.join(fleet.directory, "index.html");
      writeFileSync(
        file,
        '<h1>Off</h1><script>document.querySelector("h1").textContent = "On";</script>',
      );
      await browser.goto(fleet.url + "/library");
      await button(screen, "Save item").first().click();
      const dialog = screen.getByRole("dialog", { name: "Save item" });
      await dialog.getByLabel("Choose files").setInputFiles([file]);
      await dialog.getByRole("textbox", { name: "Title" }).fill("Script check");
      await dialog.getByRole("button", { name: "Save item", exact: true }).click();
      await button(screen, "Enable scripts").click();
      const frame = browser.frameLocator("iframe[title='Script check: index.html']");
      await expect(frame.getByRole("heading")).toHaveText("On");

      const { revision } = Schema.decodeUnknownSync(Page)(
        await client.call("actions-list", { area: "preferences" }),
      );

      await client.call("actions-run", {
        action: "SetDisplay",
        revision,
        input: { libraryScripts: false },
      });
      await expect(frame.getByRole("heading")).toHaveText("Off");
      await expect(button(screen, "Enable scripts")).toBeVisible();
    } finally {
      await client.close();
    }
  },
);

testOwner(
  "[deterministic] only the approving browser gets the pairing command once",
  async ({ fleet, browser, screen }) => {
    const client = await connectClient(fleet, browser, screen);

    try {
      const { revision } = Schema.decodeUnknownSync(Schema.Struct({ revision: Schema.String }))(
        await client.call("actions-list", { area: "pairing" }),
      );

      const { result } = Schema.decodeUnknownSync(Receipt)(
        await client.call("actions-run", {
          action: "PairMachine",
          revision,
          input: {
            purpose: null,
            features: { sessions: false, repositories: true },
          },
        }),
      );

      await browser.goto(result.link);
      await expect(screen.getByText("Pair a machine?")).toBeVisible();
      await button(screen, "Approve").click();
      await expect(button(screen, "Copy command")).toBeVisible();
      await browser.goto(result.link);
      await expect(screen.getByText("You can check the result in Settings.")).toBeVisible();
      await expect(button(screen, "Copy command")).not.toBeVisible();

      const state = Schema.decodeUnknownSync(State)(
        await client.call("actions-list", { area: "requests", target: result.requestId }),
      );

      expect(state.current[0]?.state).toBe("Done");
    } finally {
      await client.close();
    }
  },
);

testOwner(
  "[deterministic] an admin approves OpenID Connect by signing in through the proposed provider",
  async ({ fleet, browser, screen }) => {
    const client = await connectClient(fleet, browser, screen);
    const provider = await startIdentityProvider(owner.email);

    try {
      const { revision } = Schema.decodeUnknownSync(Schema.Struct({ revision: Schema.String }))(
        await client.call("actions-list", { area: "sign-in" }),
      );

      const { result } = Schema.decodeUnknownSync(Receipt)(
        await client.call("actions-run", {
          action: "SetOidcSettings",
          revision,
          input: {
            providerName: "Garden",
            issuerUrl: provider.issuer,
            clientId: "fleetfrog-e2e",
            requiredGroup: null,
            replaceSecret: true,
          },
        }),
      );

      await browser.goto(result.link);
      await screen.getByLabel("Client secret", { exact: true }).fill(provider.clientSecret);
      await button(screen, "Approve and sign in").click();
      await expect(
        screen.getByRole("switch", { name: "OpenID Connect", exact: true }),
      ).toBeChecked();

      const state = Schema.decodeUnknownSync(State)(
        await client.call("actions-list", { area: "requests", target: result.requestId }),
      );

      expect(state.current[0]?.state).toBe("Done");
    } finally {
      await provider.close();
      await client.close();
    }
  },
);

const testBuildFiles = createOwnerTest((directory) => {
  const { clean } = fixturePaths(directory);
  appendFileSync(path.join(clean, ".git/info/exclude"), "\nnode_modules/\n.env\n");
  mkdirSync(path.join(clean, "node_modules"), { recursive: true });
  writeFileSync(path.join(clean, "node_modules", "build"), "generated");
  writeFileSync(path.join(clean, ".env"), "keep");
});

testBuildFiles(
  "[deterministic] clearing build files needs approval and keeps the code",
  async ({ fleet, browser, screen }) => {
    const client = await connectClient(fleet, browser, screen);
    const { clean } = fixturePaths(fleet.directory);
    const modules = path.join(clean, "node_modules");

    try {
      const all = Schema.decodeUnknownSync(Copies)(
        await client.call("actions-list", { area: "fetch", target: "all" }),
      );

      const { machineId } = copyAt(all, clean);
      const list = (area: string) => client.call("actions-list", { area, target: machineId });
      const { revision } = Schema.decodeUnknownSync(Page)(await list("disk-use"));
      await client.call("actions-run", {
        action: "MeasureDiskUse",
        revision,
        input: { machineId, change: "Start" },
      });
      await expect
        .poll(async () => JSON.stringify(await list("clear-build-files")), { timeout: 30000 })
        .toContain("node_modules");
      const builds = Schema.decodeUnknownSync(Page)(await list("clear-build-files"));

      const receipt = Schema.decodeUnknownSync(Receipt)(
        await client.call("actions-run", {
          action: "ClearRebuildable",
          revision: builds.revision,
          input: { machineId, paths: [clean] },
        }),
      );

      await browser.goto(receipt.result.link);
      await expect(screen.getByText("node_modules", { exact: true })).toBeVisible({
        timeout: 30000,
      });
      await expect(screen.getByText(/Everything in these folders/)).toBeVisible();
      expect(existsSync(modules)).toBe(true);
      await expect(button(screen, "Clear build files")).toBeEnabled();
      await button(screen, "Clear build files").click();
      await expect(screen.getByText("Build files cleared", { exact: true })).toBeVisible({
        timeout: 30000,
      });
      await expect(screen.getByText(/Everything in these folders/)).toBeHidden();
      expect(existsSync(modules)).toBe(false);
      expect(existsSync(path.join(clean, ".env"))).toBe(true);
      expect(existsSync(path.join(clean, "README.md"))).toBe(true);
    } finally {
      await client.close();
    }
  },
);

testOwner(
  "[deterministic] an owner can dismiss and reopen a problem at an editor's request",
  async ({ fleet, browser, screen }) => {
    const client = await startSignInClient(fleet.url + "/mcp", "Orchard notebook");

    try {
      await browser.goto(await client.requestSignIn());
      await screen
        .getByRole("checkbox", { name: "Allow editing projects and saving to the Library" })
        .check();
      await button(screen, "Allow access").click();
      await expect(screen.getByText("The client got its answer.")).toBeVisible();
      await client.finishSignIn();

      const project = randomUUID();
      await client.call("projects-create", {
        project,
        commandId: randomUUID(),
        name: "Greenhouse",
      });

      const { recordId: problem } = Schema.decodeUnknownSync(
        Schema.Struct({ recordId: Schema.String }),
      )(
        await client.call("problems-report", {
          project,
          commandId: randomUUID(),
          title: "The pump leaks",
        }),
      );

      for (const [action, input, outcome] of [
        ["DismissProblem", { problem, dismiss: true }, "Marked as not worth fixing"],
        ["ReopenProblem", { problem, reopen: true }, "Problem reopened"],
      ] as const) {
        const { revision } = Schema.decodeUnknownSync(Schema.Struct({ revision: Schema.String }))(
          await client.call("actions-list", { area: "problem", target: problem }),
        );

        const { result } = Schema.decodeUnknownSync(Receipt)(
          await client.call("actions-run", { action, input, revision }),
        );

        await browser.goto(result.link);
        const link = screen.getByRole("link", { name: "The pump leaks" });
        await expect(link).toBeVisible();
        await expect(link).toHaveAttribute(
          "href",
          `/projects/${project}?tab=problems&problem=${problem}`,
        );
        await expect(screen.getByText("Greenhouse")).toBeVisible();
        await button(screen, "Approve").click();
        await expect(screen.getByText(outcome, { exact: true })).toBeVisible();
      }
    } finally {
      await client.close();
    }
  },
);
