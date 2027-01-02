import { expect } from "e2e";

import { owner } from "../../tools/e2e/environment.ts";
import { startIdentityProvider } from "../../tools/e2e/oidc.ts";
import { startSignInClient } from "../../tools/e2e/signInClient.ts";
import {
  actionConfirmation,
  mainNavigation,
  openSettingsStart,
  settingsNavigation,
} from "./testFleet.ts";
import { button, testOwner } from "./testOwner.ts";

import type { Browser } from "@e2e-dev/web";
import type { Screen } from "e2e";

async function signIn(
  { fleet, browser, screen }: { fleet: { url: string }; browser: Browser; screen: Screen },
  { email, password }: { email: string; password: string },
) {
  await browser.goto(`${fleet.url}/login`);
  await screen.getByRole("textbox", { name: "Email", exact: true }).fill(email);
  await screen.getByLabel("Password", { exact: true }).fill(password);
  await screen.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(screen.getByRole("button", { name: /^Account menu for/ })).toBeVisible();
}

async function enterProvider(
  screen: Screen,
  { issuer, clientSecret }: { issuer: string; clientSecret: string },
) {
  await screen.getByRole("textbox", { name: "Name", exact: true }).fill("E2E provider");
  await screen.getByRole("textbox", { name: "Issuer URL", exact: true }).fill(issuer);
  await screen.getByRole("textbox", { name: "Client ID", exact: true }).fill("fleetfrog-e2e");
  const secret = screen.getByLabel("Client secret", { exact: true });
  await secret.fill(clientSecret);

  return secret;
}

async function expectProviderOn(screen: Screen) {
  await expect(screen.getByRole("switch", { name: "OpenID Connect", exact: true })).toBeChecked();
}

testOwner(
  "[deterministic] password sign-in rejects wrong credentials and preserves return route",
  async ({ fleet, app, browser, screen }) => {
    await app.clearState();
    await browser.goto(`${fleet.url}/settings/audit-log/running`);
    await expect(screen.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await screen.getByRole("textbox", { name: "Email", exact: true }).fill(owner.email);
    await screen.getByLabel("Password", { exact: true }).fill(crypto.randomUUID());
    await screen.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(screen.getByRole("alert")).toContainText(/email|password|match|incorrect/i);
    await screen.getByLabel("Password", { exact: true }).fill(owner.password);
    await screen.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(screen.getByText("Nothing is running", { exact: true })).toBeVisible();
    expect(await browser.url()).toContain("/settings/audit-log/running");
    await screen.getByRole("button", { name: "Account menu for E2E owner", exact: true }).click();
    await screen.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(screen.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  },
);

testOwner(
  "[deterministic] user management creates, edits, resets password and deletes a user",
  async ({ fleet, app, browser, screen }) => {
    await browser.goto(`${fleet.url}/settings/authentication/users`);
    await screen.getByRole("button", { name: "Add user", exact: true }).click();
    let dialog = screen.getByRole("dialog", { name: "Add a user", exact: true });
    await dialog.getByRole("button", { name: "Add user", exact: true }).click();
    await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("E2E managed user");
    await dialog
      .getByRole("textbox", { name: "Email", exact: true })
      .fill("managed@e2e.example.test");
    await dialog.getByLabel("Password", { exact: true }).fill(crypto.randomUUID());
    await dialog.getByRole("button", { name: "Add user", exact: true }).click();
    await expect(dialog).toBeHidden();
    await screen.getByRole("button", { name: "Actions for E2E managed user", exact: true }).click();
    await screen.getByRole("button", { name: "Edit…", exact: true }).click();
    dialog = await actionConfirmation(screen, "Edit E2E managed user");
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("E2E renamed user");
    await dialog
      .getByRole("combobox", { name: "Role", exact: true })
      .selectOption({ value: "admin" });
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      screen.getByRole("listitem").filter({ hasText: "E2E renamed user" }),
    ).toContainText("Admin");
    await screen.getByRole("button", { name: "Actions for E2E renamed user", exact: true }).click();
    await screen.getByRole("button", { name: "Set a new password…", exact: true }).click();
    dialog = await actionConfirmation(screen, "Set E2E renamed user's password");
    const resetPassword = crypto.randomUUID();
    await dialog.getByLabel("New password", { exact: true }).fill(resetPassword);
    await dialog.getByRole("button", { name: "Set password", exact: true }).click();
    await expect(dialog).toBeHidden();
    await app.clearState();
    await signIn(
      { fleet, browser, screen },
      { email: "managed@e2e.example.test", password: resetPassword },
    );
    await expect(
      screen.getByRole("button", { name: "Account menu for E2E renamed user", exact: true }),
    ).toBeVisible();
    await app.clearState();
    await signIn({ fleet, browser, screen }, owner);
    await browser.goto(`${fleet.url}/settings/authentication/users`);
    await screen.getByRole("button", { name: "Actions for E2E renamed user", exact: true }).click();
    await screen.getByRole("button", { name: "Delete…", exact: true }).click();
    const confirmation = await actionConfirmation(screen, "Delete E2E renamed user?");
    const warning = confirmation.getByText(/permanently delete.*imported history.*backups/i);
    const remove = confirmation.getByRole("button", { name: "Delete user", exact: true });
    await expect(warning).toBeVisible();
    const description = await remove.getAttribute("aria-describedby");

    if (!description) {
      throw new Error("The delete button needs a description of the data loss.");
    }

    await expect(warning).toHaveAttribute("id", description);
    await remove.click();
    await expect(
      screen.getByRole("button", { name: "Actions for E2E renamed user", exact: true }),
    ).toHaveCount(0);
  },
);

testOwner(
  "[deterministic] regular user can use repositories but cannot open administration or cleanup",
  async ({ fleet, app, browser, screen }) => {
    await browser.goto(`${fleet.url}/settings/authentication/users`);
    await screen.getByRole("button", { name: "Add user", exact: true }).click();
    const dialog = screen.getByRole("dialog", { name: "Add a user", exact: true });
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("E2E regular user");
    await dialog
      .getByRole("textbox", { name: "Email", exact: true })
      .fill("regular@e2e.example.test");
    const userPassword = crypto.randomUUID();
    await dialog.getByLabel("Password", { exact: true }).fill(userPassword);
    await dialog.getByRole("button", { name: "Add user", exact: true }).click();
    await expect(dialog).toBeHidden();
    await browser.goto(`${fleet.url}/settings/audit-log`);
    await expect(screen.getByRole("table")).toContainText("Added E2E regular user");
    await app.clearState();
    await signIn(
      { fleet, browser, screen },
      { email: "regular@e2e.example.test", password: userPassword },
    );
    const sections = await mainNavigation(screen);
    await expect(sections.getByRole("link", { name: "Repos", exact: true })).toBeVisible();
    await expect(sections.getByRole("link", { name: /^Fleet/ })).toHaveCount(0);
    await screen.getByRole("button", { name: /^Account menu/ }).click();
    await screen.getByRole("link", { name: "Trash", exact: true }).click();
    await expect(screen.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
    await expect(screen.getByRole("heading", { name: "Repos", exact: true })).toHaveCount(0);
    await browser.goto(`${fleet.url}/repos/grid`);
    await screen
      .getByRole("row", { name: /^dirty-project / })
      .getByRole("button", { name: /main/ })
      .click();
    await expect(screen.getByRole("button", { name: "Stash", exact: true })).toBeVisible();
    await expect(
      screen.getByRole("button", { name: "More actions for this checkout" }),
    ).toHaveCount(0);

    await browser.goto(`${fleet.url}/repos`);
    await openSettingsStart(screen);
    await expect(screen.getByRole("heading", { name: "FleetFrog", exact: true })).toBeVisible();
    await expect(screen.getByText("Machines", { exact: true })).toBeVisible();
    await expect(screen.getByText("PostgreSQL", { exact: true })).toHaveCount(0);
    const settings = await settingsNavigation(screen);
    await expect(settings.getByRole("link")).toHaveCount(5);
    await settings.getByRole("link", { name: "Clients", exact: true }).click();
    await expect(screen.getByRole("button", { name: "Create token" })).toBeVisible();
    const clientSettings = await settingsNavigation(screen);
    await clientSettings.getByRole("link", { name: "Library", exact: true }).click();
    await expect(screen.getByRole("heading", { name: "Your Library", exact: true })).toBeVisible();
    await expect(screen.getByText("Storage used", { exact: true })).toBeVisible();
    await expect(screen.getByRole("heading", { name: "Hub storage", exact: true })).toHaveCount(0);
    await expect(screen.getByText("Maximum upload size", { exact: true })).toHaveCount(0);
    await expect(screen.getByText("All Libraries", { exact: true })).toHaveCount(0);
    const librarySettings = await settingsNavigation(screen);
    await librarySettings.getByRole("link", { name: "Audit log", exact: true }).click();
    await expect(screen.getByRole("heading", { name: "Audit log", exact: true })).toBeVisible();
    await expect(screen.getByRole("table")).toBeVisible();
    await expect(screen.getByRole("table")).not.toContainText("E2E regular user");

    for (const route of ["/settings/authentication/users", "/repos/archive", "/repos/trash"]) {
      await browser.goto(fleet.url + route);
      await expect(screen.getByRole("heading", { name: "Repos", exact: true })).toBeVisible();
      await expect(browser).toHaveURL(/\/repos\/(local-work|grid)$/);
      await expect(screen.getByText("Only admins can open that page.")).toBeVisible();
    }

    const forbidden = await browser.evaluate<number>(
      `async () => (await fetch('/auth/methods', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ _tag: 'DisablePasswords' }) })).status`,
    );

    expect(forbidden).toBe(403);
  },
);

testOwner(
  "[deterministic] profile name and uploaded picture persist and can be removed",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/account`);
    await screen.getByRole("textbox", { name: "Name", exact: true }).fill("E2E profile name");
    await screen.getByRole("textbox", { name: "Name", exact: true }).press("Enter");
    await expect(
      screen.getByRole("button", { name: "Account menu for E2E profile name", exact: true }),
    ).toBeVisible();
    await browser
      .locator('input[type="file"]')
      .setInputFiles("apps/web/public/apple-touch-icon.png");
    await expect(screen.getByRole("button", { name: "Remove", exact: true })).toBeVisible();
    await browser.reload();
    await expect(screen.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
      "E2E profile name",
    );
    await screen.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(screen.getByRole("button", { name: "Upload…", exact: true })).toBeVisible();
  },
);

testOwner(
  "[deterministic] change password validates confirmation and accepts the new password",
  async ({ fleet, app, browser, screen }) => {
    const changedPassword = crypto.randomUUID();
    await browser.goto(`${fleet.url}/account`);
    await screen.getByLabel("Current password", { exact: true }).fill(owner.password);
    await screen.getByLabel("New password", { exact: true }).fill(changedPassword);
    await screen.getByLabel("Confirm new password", { exact: true }).fill(crypto.randomUUID());
    await screen.getByRole("button", { name: "Change password", exact: true }).click();
    await expect(screen.getByRole("status").filter({ hasText: "don't match" })).toBeVisible();
    const confirmation = screen.getByLabel("Confirm new password", { exact: true });
    await confirmation.fill(changedPassword);
    await confirmation.press("Enter");
    await expect(screen.getByRole("dialog", { name: /^Password changed/ })).toBeVisible();
    await expect(confirmation).toBeFocused();
    await app.clearState();
    await signIn({ fleet, browser, screen }, { email: owner.email, password: changedPassword });
  },
);

testOwner(
  "[deterministic] an owner who can't sign in gets back in with a set-up code from the server",
  async ({ fleet, app, browser, screen }) => {
    await app.clearState();
    await browser.goto(`${fleet.url}/set-up`);
    const email = screen.getByRole("textbox", { name: "Your email" });
    await screen.getByRole("textbox", { name: "Set-up code" }).fill(await fleet.createSetUpCode());
    await email.fill("typo@e2e.example.test");
    await screen.getByLabel("Password", { exact: true }).fill(owner.password);
    await screen.getByLabel("Confirm password", { exact: true }).fill(owner.password);
    await button(screen, "Set up account").click();
    await expect(email).toHaveAttribute("aria-invalid", "true");
    await expect(email).toBeFocused();
    await email.fill(owner.email);
    await button(screen, "Set up account").click();
    await expect(button(screen, "Account menu for E2E owner")).toBeVisible();
    await browser.goto(`${fleet.url}/settings/authentication/users`);
    await expect(screen.getByRole("heading", { name: "1 user" })).toBeVisible();
    await browser.goto(`${fleet.url}/settings/authentication`);
    await expect(screen.getByRole("switch", { name: "Email and password" })).toBeDisabled();
  },
);

testOwner(
  "[deterministic] OpenID Connect saves discovery settings and signs in through a local provider",
  async ({ fleet, app, browser, screen }) => {
    const provider = await startIdentityProvider(owner.email);
    let client: Awaited<ReturnType<typeof startSignInClient>> | undefined;

    try {
      await browser.goto(`${fleet.url}/settings/authentication/oidc`);
      await screen.getByRole("button", { name: "Sign in and save" }).click();
      await expect(screen.getByRole("textbox", { name: "Name", exact: true })).toHaveAttribute(
        "aria-invalid",
        "true",
      );
      const secret = await enterProvider(screen, provider);
      await screen
        .getByRole("textbox", { name: "Sign-in group (optional)", exact: true })
        .fill("fleetfrog-users");
      await expect(
        screen.getByText(new URL("/auth/oidc/callback", fleet.url).href, { exact: true }),
      ).toBeVisible();
      await secret.press("Enter");
      await expectProviderOn(screen);
      await browser.goto(`${fleet.url}/settings/authentication/oidc`);

      const adminGroup = screen.getByRole("textbox", {
        name: "Admin group (optional)",
        exact: true,
      });

      await adminGroup.fill("fleetfrog-users");
      await screen.getByRole("button", { name: "Save", exact: true }).click();
      await expectProviderOn(screen);
      await browser.goto(`${fleet.url}/settings/authentication/oidc`);
      await expect(adminGroup).toHaveValue("fleetfrog-users");
      await app.clearState();
      await browser.goto(`${fleet.url}/login`);
      await screen.getByRole("link", { name: /E2E provider/ }).click();
      await expect(
        screen.getByRole("button", { name: "Account menu for E2E provider user", exact: true }),
      ).toBeVisible();
      await browser.goto(`${fleet.url}/account`);
      await expect(screen.getByRole("main").getByText(owner.email, { exact: true })).toBeVisible();
      expect(new URL(await browser.url()).pathname).toBe("/account");

      client = await startSignInClient(new URL("/mcp", fleet.url).href, "Orchard notebook");
      const request = await client.requestSignIn();
      await app.clearState();
      await browser.goto(request);
      await screen.getByRole("link", { name: /E2E provider/ }).click();
      await expect(
        screen.getByRole("heading", { name: "A client wants to connect to FleetFrog" }),
      ).toBeVisible();
    } finally {
      await client?.close();
      await provider.close();
    }
  },
);

testOwner(
  "[deterministic] someone with a password links the provider from their profile",
  async ({ fleet, app, browser, screen }) => {
    const gardener = { email: "gardener@e2e.example.test", password: crypto.randomUUID() };
    const provider = await startIdentityProvider(owner.email);

    try {
      await browser.goto(`${fleet.url}/settings/authentication/oidc`);
      const secret = await enterProvider(screen, provider);
      await secret.press("Enter");
      await expectProviderOn(screen);

      await browser.goto(`${fleet.url}/settings/authentication/users`);
      await screen.getByRole("button", { name: "Add user", exact: true }).click();
      const adding = screen.getByRole("dialog", { name: "Add a user", exact: true });
      await adding.getByRole("textbox", { name: "Name", exact: true }).fill("Gardener");
      await adding.getByRole("textbox", { name: "Email", exact: true }).fill(gardener.email);
      await adding.getByLabel("Password", { exact: true }).fill(gardener.password);
      await adding.getByRole("button", { name: "Add user", exact: true }).click();
      await expect(adding).toBeHidden();

      provider.signInAs({
        subject: "e2e-gardener",
        email: "gardener@provider.example.test",
        name: "Gardener",
      });

      await app.clearState();
      await signIn({ fleet, browser, screen }, gardener);
      await browser.goto(`${fleet.url}/account`);

      const refusal = screen.getByRole("alert").filter({ hasText: "Linking didn't work." });

      const linkWith = async (password: string) => {
        await screen.getByRole("button", { name: "Link… E2E provider", exact: true }).click();
        const linking = screen.getByRole("dialog", { name: "Link E2E provider", exact: true });
        await linking.getByLabel("Your FleetFrog password", { exact: true }).fill(password);
        await linking.getByRole("button", { name: "Continue to E2E provider" }).click();
      };

      await linkWith(crypto.randomUUID());
      await expect(refusal).toBeVisible();
      await linkWith(gardener.password);
      await expect(screen.getByText("Linked", { exact: true })).toBeVisible();
      await expect(refusal).toHaveCount(0);

      await app.clearState();
      await browser.goto(`${fleet.url}/login`);
      await screen.getByRole("link", { name: /E2E provider/ }).click();
      await expect(
        screen.getByRole("button", { name: "Account menu for Gardener", exact: true }),
      ).toBeVisible();
    } finally {
      await provider.close();
    }
  },
);

testOwner(
  "[deterministic] the hub refuses requests that another site makes with an admin's session",
  async ({ fleet }) => {
    const { url } = fleet;
    const json = { "Content-Type": "application/json" };

    const signedIn = await fetch(`${url}/auth/login`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ email: owner.email, password: owner.password }),
    });

    const Cookie = signedIn.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");

    const requests = [
      ["/rpc", { headers: { Cookie } }],
      ["/client", { method: "POST", headers: { Cookie, "Content-Type": "application/x-ndjson" } }],
      ["/auth/login", { method: "POST", headers: json }],
      ["/auth/methods", { method: "POST", headers: { Cookie, ...json } }],
      ["/auth/oidc/activate", { method: "POST", headers: { Cookie } }],
      ["/auth/oidc/link", { method: "POST", headers: { Cookie } }],
      ["/auth/tailscale", { method: "POST", headers: { Cookie } }],
      ["/auth/logout", { method: "POST", headers: { Cookie } }],
    ] as const;

    for (const [route, { headers, ...init }] of requests) {
      const foreign = await fetch(url + route, {
        ...init,
        headers: { ...headers, Origin: "https://attacker.example" },
      });

      const own = await fetch(url + route, {
        ...init,
        headers: { ...headers, Origin: url },
        redirect: "manual",
      });

      expect([route, own.status === 403, foreign.status]).toEqual([route, false, 403]);
    }
  },
);

testOwner(
  "[deterministic] tracing without a receiver offers setup instructions instead of a switch",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/settings/tracing`);
    await expect(screen.getByText("The hub sends no traces anywhere")).toBeVisible();
    await expect(screen.getByText("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT")).toBeVisible();
    await expect(
      screen.getByRole("link", { name: /Set up tracing with Docker Compose/ }),
    ).toHaveAttribute(
      "href",
      "https://github.com/jameswyse/fleetfrog/blob/HEAD/docs/hosting.md#send-traces-to-an-opentelemetry-receiver",
    );
    await expect(screen.getByRole("switch", { name: "Send traces" })).toHaveCount(0);
    await expect(screen.getByRole("link", { name: /Open traces/ })).toHaveCount(0);
  },
);
