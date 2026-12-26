import { expect } from "e2e";

import { owner } from "../../tools/e2e/environment.ts";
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
      await button(screen, "Allow access").click();
      await expect(screen.getByText("The client got its answer.")).toBeVisible();
      await client.finishSignIn();
      expect(await client.listTools()).toContain("sessions-list");
      expect(await client.listTools()).toContain("actions-run");

      await browser.goto(`${fleet.url}/settings/clients`);

      const connected = screen
        .getByRole("listitem")
        .filter({ has: screen.getByRole("heading", { name: "Orchard notebook" }) });

      await expect(connected).toContainText("Can edit all projects · Can’t read sessions");
      await expect(connected).toContainText("Can change settings");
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
