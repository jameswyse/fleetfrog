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
          current: Schema.Array(Schema.Struct({ machineId: Schema.String, path: Schema.String })),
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
          input: { target, ...copy },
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
      await expect
        .poll(
          async () =>
            Schema.decodeUnknownSync(
              Schema.Struct({
                current: Schema.Struct({
                  batch: Schema.Struct({ counts: Schema.Struct({ Succeeded: Schema.Int }) }),
                }),
              }),
            )(await client.call("actions-list", { area: "batch", target: batchId })).current.batch
              .counts.Succeeded,
        )
        .toBe(1);

      await browser.goto(`${fleet.url}/settings/clients`);

      const connected = screen
        .getByRole("listitem")
        .filter({ has: screen.getByRole("heading", { name: "Orchard notebook" }) });

      await expect(connected).toContainText("Can edit all projects · Can’t read sessions");
      await expect(connected).toContainText("Can change settings");
      await expect(connected).toContainText("Can act on repos and machines");
      await expect(connected).toContainText("Signed in through 127.0.0.1");
      await connected.getByRole("button", { name: /Revoke access/ }).click();
      await button(screen, "Revoke access").click();
      await expect(connected).toHaveCount(0);
      await client.requestSignIn();
    } finally {
      await client.close();
    }
  },
);
