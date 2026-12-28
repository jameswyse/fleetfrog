import path from "node:path";

import { expect } from "e2e";
import { Schema } from "effect";

import { owner } from "../../tools/e2e/environment.ts";
import { fixturePaths, git } from "../../tools/e2e/repositories.ts";
import { startSignInClient } from "../../tools/e2e/signInClient.ts";
import { button, testOwner } from "./testOwner.ts";

testOwner(
  "[deterministic] an MCP client connects by its address alone, once its owner signs in and allows it",
  async ({ fleet, app, browser, screen }) => {
    const client = await startSignInClient(`${fleet.url}/mcp`, "Orchard notebook");

    try {
      const request = await client.requestSignIn();
      await app.clearState();
      await browser.goto(request);
      await screen.getByRole("textbox", { name: "Email", exact: true }).fill(owner.email);
      await screen.getByLabel("Password", { exact: true }).fill(owner.password);
      await button(screen, "Sign in").click();
      await expect(
        screen.getByRole("heading", { name: "A client wants to connect to FleetFrog" }),
      ).toBeVisible();
      await expect(screen.getByText(/an app on this device/)).toBeVisible();
      await button(screen, "Cancel and return to client").click();
      await expect(screen.getByText("The client got its answer.")).toBeVisible();
      expect(client.refusal()).toBe("access_denied");

      await browser.goto(await client.requestSignIn());
      await screen
        .getByRole("checkbox", { name: "Allow editing projects and saving to the Library" })
        .check();
      await screen.getByRole("checkbox", { name: "Allow changing settings" }).check();
      await screen.getByRole("checkbox", { name: "Allow repo and machine actions" }).check();
      await button(screen, "Allow access").click();
      await expect(screen.getByText("The client got its answer.")).toBeVisible();
      await client.finishSignIn();
      expect(await client.listTools()).toContain("sessions-list");
      expect(await client.listTools()).toContain("actions-run");

      const target = "all";

      const copies = Schema.decodeUnknownSync(
        Schema.Struct({
          revision: Schema.String,
          current: Schema.Array(
            Schema.Struct({
              machineId: Schema.String,
              path: Schema.String,
              repositoryKey: Schema.String,
            }),
          ),
        }),
      )(await client.call("actions-list", { area: "fetch", target }));

      const checkout = fixturePaths(fleet.directory).clone;
      git(path.join(fleet.directory, "clone-project.git"), "branch", "new-branch", "main");
      const copy = copies.current.find((item) => item.path === checkout);

      if (!copy) {
        throw new Error("The test checkout is missing.");
      }

      const before = git(checkout, "rev-parse", "HEAD");

      const { batchId } = Schema.decodeUnknownSync(Schema.Struct({ batchId: Schema.String }))(
        await client.call("actions-run", {
          action: "Fetch",
          revision: copies.revision,
          input: { target, machineId: copy.machineId, path: copy.path },
        }),
      );

      await expect
        .poll(() =>
          git(
            checkout,
            "branch",
            "--remotes",
            "--list",
            "origin/new-branch",
            "--format=%(objectname)",
          ),
        )
        .toBe(before);
      expect(git(checkout, "rev-parse", "HEAD")).toBe(before);

      const succeeded = async (id: string) => {
        await expect
          .poll(
            async () =>
              Schema.decodeUnknownSync(
                Schema.Struct({
                  current: Schema.Struct({
                    batch: Schema.Struct({ counts: Schema.Struct({ Succeeded: Schema.Int }) }),
                  }),
                }),
              )(await client.call("actions-list", { area: "batch", target: id })).current.batch
                .counts.Succeeded,
          )
          .toBe(1);
      };

      await succeeded(batchId);

      const run = async (action: string, input: Schema.JsonObject & { target: string }) => {
        const { revision } = Schema.decodeUnknownSync(Schema.Struct({ revision: Schema.String }))(
          await client.call("actions-list", { area: action.toLowerCase(), target: input.target }),
        );

        const result = Schema.decodeUnknownSync(Schema.Struct({ batchId: Schema.String }))(
          await client.call("actions-run", { action, revision, input }),
        );

        await succeeded(result.batchId);
      };

      const { machineId, repositoryKey } = copy;
      await run("Pull", { target: repositoryKey, targets: [copy] });
      const fixtures = fixturePaths(fleet.directory);
      const dirty = copies.current.find((item) => item.path === fixtures.dirty);

      if (!dirty) {
        throw new Error("The checkout with changes is missing.");
      }

      await run("Stash", {
        target: dirty.repositoryKey,
        machineId: dirty.machineId,
        path: dirty.path,
      });
      expect(git(dirty.path, "status", "--porcelain")).toBe("");
      expect(git(dirty.path, "stash", "show", "--name-only")).toBe("README.md");
      await run("Switch", {
        target: repositoryKey,
        machineId,
        path: checkout,
        branch: "feature/e2e",
      });
      expect(git(checkout, "branch", "--show-current")).toBe("feature/e2e");
      const destination = path.join(fixtures.projects, "client-clone");
      await run("Clone", {
        target: repositoryKey,
        clones: [{ machineId, repositoryKey, destination }],
      });
      expect(git(destination, "rev-parse", "HEAD")).toBe(before);

      await browser.goto(`${fleet.url}/settings/clients`);

      const connected = screen
        .getByRole("listitem")
        .filter({ has: screen.getByRole("heading", { name: "Orchard notebook" }) });

      await expect(connected).toContainText("Can edit all projects · Can’t read sessions");
      await expect(connected).toContainText("Can change settings");
      await expect(connected).toContainText("Can act on repos and machines");
      await expect(connected).toContainText("Signed in through 127.0.0.1");
      const edit = connected.getByRole("button", { name: /Edit access/ });
      const editor = screen.getByRole("dialog", { name: "Edit access" });
      await edit.click();
      await editor.getByRole("textbox", { name: "Client name" }).press("Escape");
      await expect(edit).toBeFocused();
      await edit.click();
      const name = editor.getByRole("textbox", { name: "Client name" });
      await name.fill("Notebook");
      await name.press("Escape");
      await expect(name).toHaveValue("Notebook");
      await button(screen, "Cancel").click();
      await expect(edit).toBeFocused();
      await connected.getByRole("button", { name: /Revoke access/ }).click();
      await button(screen, "Revoke access").click();
      await expect(connected).toHaveCount(0);
      await expect(screen.getByRole("heading", { name: "Clients", exact: true })).toBeFocused();
      await client.requestSignIn();
    } finally {
      await client.close();
    }
  },
);
