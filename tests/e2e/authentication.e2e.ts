import { beforeEach, afterEach, test } from "@e2e-dev/web";
import { expect } from "e2e";

import { dashboardUrl } from "../../tools/e2e/dashboard.ts";
import { startIdentityProvider } from "../../tools/e2e/oidc.ts";
import { startSignInClient } from "../../tools/e2e/signInClient.ts";
import { mainNavigation, openPage, settingsNavigation } from "./testFleet.ts";

import type { App, Screen } from "e2e";

const adminEmail = "admin@e2e.example.test";
const adminPassword = crypto.randomUUID();
const changedPassword = crypto.randomUUID();

async function login(app: App, screen: Screen, email = adminEmail, password = adminPassword) {
  await app.open("/login");
  await screen.getByRole("textbox", { name: "Email", exact: true }).fill(email);
  await screen.getByLabel("Password", { exact: true }).fill(password);
  await screen.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(screen.getByRole("button", { name: /^Account menu for/ })).toBeVisible();
}

beforeEach(async ({ app, screen }) => {
  await app.open("/settings/authentication");
  await screen.getByRole("switch", { name: "Email and password", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Turn on password sign-in", exact: true });
  await dialog.getByRole("textbox", { name: "Your name", exact: true }).fill("E2E admin");
  await dialog.getByRole("textbox", { name: "Your email", exact: true }).fill(adminEmail);
  await dialog.getByLabel("Password", { exact: true }).fill(adminPassword);
  await dialog.getByLabel("Confirm password", { exact: true }).fill(adminPassword);
  await dialog.getByRole("button", { name: "Turn on", exact: true }).press("Enter");
  await expect(
    screen.getByRole("button", { name: "Account menu for E2E admin", exact: true }),
  ).toBeVisible();
});

afterEach(async () => {
  const url = dashboardUrl();

  const headers = { "Content-Type": "application/json", Origin: url };

  for (const password of [adminPassword, changedPassword]) {
    const response = await fetch(`${url}/auth/login`, {
      method: "POST",
      headers,
      body: JSON.stringify({ email: adminEmail, password }),
    });

    if (!response.ok) {
      continue;
    }

    const cookie = response.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");

    const disabled = await fetch(`${url}/auth/methods`, {
      method: "POST",
      headers: { ...headers, Cookie: cookie },
      body: JSON.stringify({ _tag: "TurnOff" }),
    });

    if (!disabled.ok) {
      throw new Error(`Could not restore open sign-in: ${disabled.status}`);
    }

    return;
  }

  const response = await fetch(`${url}/auth/methods`, {
    method: "POST",
    headers,
    body: JSON.stringify({ _tag: "TurnOff" }),
  });

  if (!response.ok) {
    throw new Error(`Could not restore authentication after the test: ${response.status}`);
  }
});

test("[deterministic] password sign-in rejects wrong credentials and preserves return route", async ({
  app,
  screen,
  browser,
}) => {
  await app.clearState();
  await app.open("/settings/audit-log/running");
  await expect(screen.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await screen.getByRole("textbox", { name: "Email", exact: true }).fill(adminEmail);
  await screen.getByLabel("Password", { exact: true }).fill(crypto.randomUUID());
  await screen.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(screen.getByRole("alert")).toContainText(/email|password|match|incorrect/i);
  await screen.getByLabel("Password", { exact: true }).fill(adminPassword);
  await screen.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(screen.getByRole("heading", { name: "Running", exact: true })).toBeVisible();
  expect(await browser.url()).toContain("/settings/audit-log/running");
  await screen.getByRole("button", { name: "Account menu for E2E admin", exact: true }).click();
  await screen.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(screen.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

test("[deterministic] user management creates, edits, resets password and deletes a user", async ({
  app,
  screen,
}) => {
  await app.open("/settings/authentication/users");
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
  dialog = screen.getByRole("dialog", { name: "Edit E2E managed user", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("E2E renamed user");
  await dialog
    .getByRole("combobox", { name: "Role", exact: true })
    .selectOption({ value: "admin" });
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(screen.getByRole("listitem").filter({ hasText: "E2E renamed user" })).toContainText(
    "Admin",
  );
  await screen.getByRole("button", { name: "Actions for E2E renamed user", exact: true }).click();
  await screen.getByRole("button", { name: "Set a new password…", exact: true }).click();
  dialog = screen.getByRole("dialog");
  const resetPassword = crypto.randomUUID();
  await dialog.getByLabel("New password", { exact: true }).fill(resetPassword);
  await dialog.getByRole("button", { name: "Set password", exact: true }).click();
  await expect(dialog).toBeHidden();
  await app.clearState();
  await login(app, screen, "managed@e2e.example.test", resetPassword);
  await expect(
    screen.getByRole("button", { name: "Account menu for E2E renamed user", exact: true }),
  ).toBeVisible();
  await app.clearState();
  await login(app, screen);
  await app.open("/settings/authentication/users");
  await screen.getByRole("button", { name: "Actions for E2E renamed user", exact: true }).click();
  await screen.getByRole("button", { name: "Delete…", exact: true }).click();
  const confirmation = screen.getByRole("dialog");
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
});

test("[deterministic] regular user can use repositories but cannot open administration or cleanup", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/settings/authentication/users");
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
  await app.open("/settings/audit-log");
  await expect(screen.getByRole("table")).toContainText("Added E2E regular user");
  await app.clearState();
  await login(app, screen, "regular@e2e.example.test", userPassword);
  const sections = await mainNavigation(screen);
  await expect(sections.getByRole("link", { name: "Repos", exact: true })).toBeVisible();
  await expect(sections.getByRole("link", { name: /^Fleet/ })).toHaveCount(0);
  await screen.getByRole("button", { name: /^Account menu/ }).click();
  await screen.getByRole("link", { name: "Trash", exact: true }).click();
  await expect(screen.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  await expect(screen.getByRole("heading", { name: "Repos", exact: true })).toHaveCount(0);
  await app.open("/repos");
  await screen
    .getByRole("row", { name: /^dirty-project / })
    .getByRole("button", { name: /main/ })
    .click();
  await expect(screen.getByRole("button", { name: "Stash", exact: true })).toBeVisible();
  await expect(screen.getByRole("button", { name: "More actions for this checkout" })).toHaveCount(
    0,
  );

  await app.open("/repos");
  await openPage(screen, "Settings");
  await expect(screen.getByRole("heading", { name: "Sessions", exact: true })).toBeVisible();
  await expect(screen.getByRole("button", { name: "Download purges.json" })).toBeVisible();
  await expect(screen.getByRole("table")).toHaveCount(0);
  const settings = await settingsNavigation(screen);
  await expect(settings.getByRole("link")).toHaveCount(4);
  await settings.getByRole("link", { name: "Clients", exact: true }).click();
  await expect(screen.getByRole("button", { name: "Create token" })).toBeVisible();
  await (
    await settingsNavigation(screen)
  )
    .getByRole("link", { name: "Audit log", exact: true })
    .click();
  await expect(screen.getByRole("heading", { name: "Audit log", exact: true })).toBeVisible();
  await expect(screen.getByRole("table")).toBeVisible();
  await expect(screen.getByRole("table")).not.toContainText("E2E regular user");

  for (const route of ["/settings/authentication/users", "/repos/archive"]) {
    await app.open(route);
    await expect(screen.getByRole("heading", { name: "Repos", exact: true })).toBeVisible();
    expect(new URL(await browser.url()).pathname).toBe("/repos");
  }

  const forbidden = await browser.evaluate<number>(
    `async () => (await fetch('/auth/methods', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ _tag: 'TurnOff' }) })).status`,
  );

  expect(forbidden).toBe(403);
});

test("[deterministic] profile name and uploaded picture persist and can be removed", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/account");
  await screen.getByRole("textbox", { name: "Name", exact: true }).fill("E2E profile name");
  await screen.getByRole("textbox", { name: "Name", exact: true }).press("Enter");
  await expect(
    screen.getByRole("button", { name: "Account menu for E2E profile name", exact: true }),
  ).toBeVisible();
  await browser.locator('input[type="file"]').setInputFiles("apps/web/public/apple-touch-icon.png");
  await expect(screen.getByRole("button", { name: "Remove", exact: true })).toBeVisible();
  await browser.reload();
  await expect(screen.getByRole("textbox", { name: "Name", exact: true })).toHaveValue(
    "E2E profile name",
  );
  await screen.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(screen.getByRole("button", { name: "Upload…", exact: true })).toBeVisible();
});

test("[deterministic] change password validates confirmation and accepts the new password", async ({
  app,
  screen,
}) => {
  await app.open("/account");
  await screen.getByLabel("Current password", { exact: true }).fill(adminPassword);
  await screen.getByLabel("New password", { exact: true }).fill(changedPassword);
  await screen.getByLabel("Confirm new password", { exact: true }).fill(crypto.randomUUID());
  await screen.getByRole("button", { name: "Change password", exact: true }).click();
  await expect(screen.getByRole("status").filter({ hasText: "don't match" })).toBeVisible();
  const confirmation = screen.getByLabel("Confirm new password", { exact: true });
  await confirmation.fill(changedPassword);
  await confirmation.press("Enter");
  await expect(screen.getByRole("status").filter({ hasText: "Password changed" })).toBeVisible();
  await expect(confirmation).toBeFocused();
  await app.clearState();
  await login(app, screen, adminEmail, changedPassword);
});

test("[deterministic] turning off password sign-in requires confirmation", async ({
  app,
  screen,
}) => {
  await expect(
    screen.getByRole("switch", { name: "Email and password", exact: true }),
  ).toBeFocused();
  await app.open("/settings/authentication");
  await screen.getByRole("switch", { name: "Email and password", exact: true }).click();
  let dialog = screen.getByRole("dialog", { name: "Turn off sign-in?", exact: true });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    screen.getByRole("switch", { name: "Email and password", exact: true }),
  ).toBeChecked();
  await screen.getByRole("switch", { name: "Email and password", exact: true }).click();
  dialog = screen.getByRole("dialog", { name: "Turn off sign-in?", exact: true });
  await dialog.getByRole("button", { name: "Turn off sign-in", exact: true }).click();
  await expect(screen.getByRole("button", { name: "Preferences", exact: true })).toBeVisible();
  await app.clearState();
  await app.open("/repos");
  await screen.getByRole("button", { name: "Preferences", exact: true }).click();
  await screen.getByRole("link", { name: "Trash", exact: true }).click();
  await expect(screen.getByRole("heading", { name: "Repos", exact: true })).toBeVisible();
  await expect(screen.getByRole("heading", { name: "Library", exact: true })).toHaveCount(0);
});

test("[deterministic] OpenID Connect saves discovery settings and signs in through a local provider", async ({
  app,
  screen,
  browser,
}) => {
  const provider = await startIdentityProvider(adminEmail);
  let client: Awaited<ReturnType<typeof startSignInClient>> | undefined;

  try {
    await app.open("/settings/authentication/oidc");
    await screen.getByRole("button", { name: "Save", exact: true }).click();
    await expect(screen.getByRole("textbox", { name: "Name", exact: true })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await screen.getByRole("textbox", { name: "Name", exact: true }).fill("E2E provider");
    await screen.getByRole("textbox", { name: "Issuer URL", exact: true }).fill(provider.issuer);
    await screen.getByRole("textbox", { name: "Client ID", exact: true }).fill("fleetfrog-e2e");
    const secret = screen.getByLabel("Client secret", { exact: true });
    await secret.fill(provider.clientSecret);

    await screen.getByRole("textbox", { name: "Dashboard URL", exact: true }).fill(app.baseUrl);
    await screen
      .getByRole("textbox", { name: "Sign-in group (optional)", exact: true })
      .fill("fleetfrog-users");
    await expect(
      screen.getByText(new URL("/auth/oidc/callback", app.baseUrl).href, { exact: true }),
    ).toBeVisible();
    await secret.press("Enter");
    await expect(
      screen.getByRole("status").filter({ hasText: "Saved. Connected to the provider." }),
    ).toBeVisible();
    await expect(secret).toBeFocused();
    await app.open("/settings/authentication");
    const providerSwitch = screen.getByRole("switch", { name: "OpenID Connect", exact: true });
    await providerSwitch.press("Enter");
    await screen.getByRole("button", { name: "Sign in with E2E provider", exact: true }).click();
    await expect(providerSwitch).toBeChecked();
    await app.open("/settings/authentication/oidc");
    await screen
      .getByRole("textbox", { name: "Admin group (optional)", exact: true })
      .fill("fleetfrog-users");
    await screen.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      screen.getByRole("status").filter({ hasText: "OpenID Connect is off" }),
    ).toBeVisible();
    await app.open("/settings/authentication");
    await expect(providerSwitch).not.toBeChecked();
    await providerSwitch.press("Enter");
    await screen.getByRole("button", { name: "Sign in with E2E provider", exact: true }).click();
    await expect(providerSwitch).toBeChecked();
    await app.clearState();
    await app.open("/login");
    await screen.getByRole("link", { name: /E2E provider/ }).click();
    await expect(
      screen.getByRole("button", { name: "Account menu for E2E provider user", exact: true }),
    ).toBeVisible();
    await app.open("/account");
    await expect(screen.getByRole("main").getByText(adminEmail, { exact: true })).toBeVisible();
    expect(new URL(await browser.url()).pathname).toBe("/account");

    client = await startSignInClient(new URL("/mcp", app.baseUrl).href, "Orchard notebook");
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
});

test("[deterministic] the hub refuses requests that another site makes with an admin's session", async () => {
  const url = dashboardUrl();
  const json = { "Content-Type": "application/json" };

  const signedIn = await fetch(`${url}/auth/login`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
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
});
