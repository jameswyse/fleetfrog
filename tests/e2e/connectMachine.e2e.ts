import { expect } from "e2e";

import { owner } from "../../tools/e2e/environment.ts";
import { startPairing } from "../../tools/e2e/pairMachine.ts";
import { button, testOwner } from "./testOwner.ts";

testOwner(
  "[deterministic] a machine joins once its admin signs in and approves it, with nothing pasted",
  async ({ fleet, app, browser, screen }) => {
    const { link, machine, result } = await startPairing(fleet.url, fleet.directory, "approved");

    await app.clearState();
    await browser.goto(link);
    await screen.getByRole("textbox", { name: "Email", exact: true }).fill(owner.email);
    await screen.getByLabel("Password", { exact: true }).fill(owner.password);
    await button(screen, "Sign in").click();

    const title = screen.getByRole("heading", { name: `Add ${machine} to your fleet?` });
    await expect(title).toBeVisible();
    await screen.getByRole("radio", { name: "No", exact: true }).check();
    await button(screen, `Add ${machine}`).click();
    await expect(
      screen.getByRole("heading", { name: `${machine} is in your fleet` }),
    ).toBeVisible();
    expect((await result()).paired).toBe(true);

    const address = await browser.evaluate<string>("() => location.href");
    expect(address).not.toContain("code");

    await browser.reload();
    await expect(
      screen.getByRole("heading", { name: `${machine} is in your fleet` }),
    ).toBeVisible();
    await browser.goto(link);
    await screen.getByRole("radio", { name: "No", exact: true }).check();
    await button(screen, `Add ${machine}`).click();
    await expect(screen.getByRole("alert")).toContainText("already approved");
  },
);

testOwner(
  "[deterministic] a declined or abandoned request adds nothing, and the page says what to do",
  async ({ fleet, browser, screen }) => {
    const declined = await startPairing(fleet.url, fleet.directory, "declined");
    await browser.goto(declined.link);
    await button(screen, "Decline").click();
    await expect(screen.getByRole("heading", { name: "Request declined" })).toBeVisible();
    const { paired, output } = await declined.result();
    expect(paired).toBe(false);
    expect(output).toContain("The request was declined.");

    const abandoned = await startPairing(fleet.url, fleet.directory, "abandoned");
    const { machine } = abandoned;
    await browser.goto(abandoned.link);
    await screen.getByRole("radio", { name: "No", exact: true }).check();
    await abandoned.cancel();
    await button(screen, `Add ${machine}`).click();
    await expect.poll(() => browser.evaluate<string>("() => location.protocol")).not.toBe("http:");
    await browser.back();
    await expect(screen.getByRole("heading", { name: `${machine} is approved` })).toBeVisible();
    await expect(screen.getByText(/You can start again there/)).toBeVisible();
  },
);
