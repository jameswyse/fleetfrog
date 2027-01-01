import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { test } from "@e2e-dev/web";
import { expect } from "e2e";
import { Schema } from "effect";

import { MachineId } from "../../packages/protocol/src/domain/machine.ts";
import { agentBinary, inheritedEnvironment } from "../../tools/e2e/environment.ts";
import { fleetDirectory } from "../../tools/e2e/fleetDirectory.ts";
import { fixturePaths } from "../../tools/e2e/repositories.ts";
import { fleetSnapshot, machineSettings } from "./testFleet.ts";

const directory = fleetDirectory();
const fixtures = fixturePaths(directory);

test("[deterministic] phone settings keep links in reading order and fit large text", async ({
  app,
  browser,
  screen,
}) => {
  const settings = screen.getByRole("navigation", { name: "Settings" });

  const columns = () =>
    browser.evaluate<number>(
      "new Set([...document.querySelectorAll('#settings-features a')].map(link => link.offsetLeft)).size",
    );

  const overflow = () =>
    browser.evaluate<number>("document.documentElement.scrollWidth - innerWidth");

  await browser.setViewport({ width: 320, height: 844 });
  await app.open("/settings/about");
  await expect(screen.getByText("PostgreSQL")).toBeVisible();
  await settings.getByRole("button", { name: "All settings" }).click();
  await expect.poll(columns).toBe(2);
  await settings.getByRole("link", { name: "Scanning" }).press("Tab");
  await expect(settings.getByRole("link", { name: "Cleanup" })).toBeFocused();
  await browser.keyboard.press("Tab");
  await expect(settings.getByRole("link", { name: "Automation" })).toBeFocused();

  await browser.evaluate('document.documentElement.style.fontSize = "200%"');
  await expect.poll(columns).toBe(1);
  await expect.poll(overflow).toBe(0);
  await settings.getByRole("button", { name: "All settings" }).click();
  await expect.poll(overflow).toBe(0);
});

test("[deterministic] appearance settings persist after reload", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/account");
  await screen.getByRole("button", { name: "Dark", exact: true }).click();
  await expect(browser.locator("html")).toHaveAttribute("data-color-scheme", "dark");
  await screen.getByRole("switch", { name: "Blur emails and usernames" }).click();
  await expect(screen.getByRole("switch", { name: "Blur emails and usernames" })).toBeChecked();
  await browser.reload();
  await expect(screen.getByRole("button", { name: "Dark", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(screen.getByRole("switch", { name: "Blur emails and usernames" })).toBeChecked();
  await screen.getByRole("switch", { name: "Blur emails and usernames" }).click();
  await screen.getByRole("button", { name: "Light", exact: true }).click();
  await expect(screen.getByRole("button", { name: "Light", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await screen.getByRole("button", { name: "System", exact: true }).click();
});

test("[deterministic] quick theme menu links to appearance", async ({ app, screen }) => {
  await app.open("/repos");
  await screen.getByRole("button", { name: "Preferences", exact: true }).click();
  await screen.getByRole("button", { name: "Dark", exact: true }).click();
  await expect(screen.getByRole("button", { name: "Dark", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await screen.getByRole("link", { name: "Appearance", exact: true }).click();
  await expect(screen.getByRole("heading", { name: "Appearance", exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "System", exact: true }).click();
});

test("[deterministic] scanning intervals reject invalid values and persist valid changes", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/settings/scanning");
  const input = screen.getByLabel("Git status when a dashboard is on screen", { exact: true });
  await input.fill("1");
  await input.press("Enter");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(screen.getByText("Enter an interval of at least 5 seconds.")).toBeVisible();
  expect((await fleetSnapshot()).polling.watchingStatusSeconds).toBe(5);
  await input.fill("6");
  await input.press("Enter");
  await expect.poll(async () => (await fleetSnapshot()).polling.watchingStatusSeconds).toBe(6);
  await browser.reload();
  await expect(input).toHaveValue("6");
  await input.fill("5");
  await input.press("Enter");
  await expect.poll(async () => (await fleetSnapshot()).polling.watchingStatusSeconds).toBe(5);
});

test("[deterministic] machine display name and icon persist in hub and grid", async ({
  app,
  screen,
  browser,
}) => {
  await machineSettings(app, screen);
  const name = screen.getByRole("textbox", { name: "Display name" });
  const changeIcon = screen.getByRole("button").filter({ hasText: "Change icon" });

  try {
    await name.fill("Renamed E2E machine");
    await name.press("Enter");
    await expect
      .poll(async () =>
        (await fleetSnapshot()).machines.some(
          (machine) => machine.customName === "Renamed E2E machine",
        ),
      )
      .toBe(true);
    await changeIcon.click();
    await screen.getByRole("tab", { name: "Devices", exact: true }).click();
    await screen.getByRole("searchbox", { name: "Search devices" }).fill("8-bay NAS");
    await screen.getByRole("radio", { name: "NAS, eight bays", exact: true }).check();
    await expect
      .poll(async () =>
        (await fleetSnapshot()).machines.some(
          ({ customIcon }) => customIcon?._tag === "Device" && customIcon.name === "nas-8",
        ),
      )
      .toBe(true);
    await browser.reload();
    await expect(name).toHaveValue("Renamed E2E machine");
    await changeIcon.click();
    await expect(screen.getByRole("radio", { name: "NAS, eight bays", exact: true })).toBeChecked();
    await app.open("/repos/grid");
    await expect(
      screen.getByRole("columnheader").filter({ hasText: "Renamed E2E machine" }),
    ).toBeVisible();
  } finally {
    const fleet = await fleetSnapshot();
    const machine = fleet.machines.find((item) => item.customName === "Renamed E2E machine");

    if (machine !== undefined) {
      await app.open(`/fleet/${machine.id}?tab=settings`);
      await name.fill("E2E machine");
      await name.press("Enter");
      await expect(name).toHaveValue("E2E machine");
    }
  }
});

test("[deterministic] add, create, reorder and remove a repository folder", async ({
  app,
  screen,
}) => {
  await machineSettings(app, screen);
  const folder = path.join(directory, "added-projects");
  const input = screen.getByRole("textbox", { name: "New repository folder" });
  await input.fill("relative-folder");
  await screen.getByRole("button", { name: "Add", exact: true }).click();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await input.fill(folder);
  await screen.getByRole("button", { name: "Add", exact: true }).click();
  await expect.poll(() => existsSync(folder)).toBe(true);
  await screen.getByRole("button", { name: `Make ${folder} the default`, exact: true }).click();
  await expect
    .poll(
      async () =>
        (await fleetSnapshot()).machines.find((machine) => machine.customName === "E2E machine")
          ?.discoveryRoots[0]?.path,
    )
    .toBe(folder);
  await screen.getByRole("button", { name: `Remove ${folder}`, exact: true }).click();
  await expect
    .poll(async () =>
      (await fleetSnapshot()).machines
        .find((machine) => machine.customName === "E2E machine")
        ?.discoveryRoots.map((root) => root.path),
    )
    .toEqual([fixtures.projects]);
  expect(existsSync(folder)).toBe(true);
});

test("[deterministic] archive folder validates paths and creates a missing directory", async ({
  app,
  screen,
}) => {
  await machineSettings(app, screen);
  const input = screen.getByRole("textbox", { name: "Archive folder", exact: true });
  await input.fill("relative-archive");
  await input.press("Enter");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  const folder = path.join(directory, "new-archive");
  await input.fill(folder);
  await input.press("Enter");
  await expect.poll(() => existsSync(folder)).toBe(true);
  await expect
    .poll(
      async () =>
        (await fleetSnapshot()).machines.find((machine) => machine.customName === "E2E machine")
          ?.archiveFolderStatus,
    )
    .toBe("Folder");
  await expect(input).toHaveValue(folder);
  await input.fill(fixtures.archive);
  await input.press("Enter");
  await expect
    .poll(
      async () =>
        (await fleetSnapshot()).machines.find((machine) => machine.customName === "E2E machine")
          ?.archiveFolder,
    )
    .toBe(fixtures.archive);
});

test("[deterministic] the pairing command copies over plain HTTP, where browsers have no clipboard API", async ({
  app,
  screen,
  browser,
}) => {
  await browser.addInitScript("delete Navigator.prototype.clipboard");
  await app.open("/fleet/pair");
  await screen.getByRole("radio", { name: "Yes", exact: true }).check();
  await screen.getByRole("button", { name: "Create pairing code", exact: true }).click();
  await screen.getByRole("button", { name: "Copy command", exact: true }).click();
  await expect(screen.getByText("Copied the command", { exact: true })).toBeVisible();
  const search = screen.getByRole("searchbox", { name: "Search machines" });
  await search.press("ControlOrMeta+V");
  await expect(search).toHaveValue(/ffp1_/);
});

test("[deterministic] pairing codes rotate, pair a temporary agent and remove its machine", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/fleet/pair");
  const purpose = screen.getByRole("combobox", { name: "Purpose", exact: true });
  const repositories = screen.getByRole("switch", { name: "Repositories", exact: true });
  const sessions = screen.getByRole("switch", { name: "Agent sessions", exact: true });
  const create = screen.getByRole("button", { name: "Create pairing code", exact: true });
  const no = screen.getByRole("radio", { name: "No", exact: true });
  await expect(repositories).toBeChecked();
  await expect(create).toBeDisabled();
  await expect(create).toHaveAttribute("aria-describedby", "sessions-required");
  await purpose.selectOption("Development");
  await expect(screen.getByRole("radio", { name: "Yes", exact: true })).not.toBeChecked();
  await expect(no).not.toBeChecked();
  await no.check();
  await purpose.selectOption("Server");
  await expect(no).toBeChecked();
  await expect(repositories).not.toBeChecked();
  await repositories.click();
  await create.click();

  const readInvitation = async () =>
    (await browser.locator("code").allTextContents())
      .map((text) => /ffp1_[\w-]+/.exec(text)?.[0])
      .find((invitation) => invitation !== undefined);

  await expect.poll(async () => (await readInvitation()) !== undefined).toBe(true);
  const first = await readInvitation();
  await screen.getByRole("button", { name: "New code", exact: true }).click();
  await expect
    .poll(async () => {
      const current = await readInvitation();

      return current !== undefined && current !== first;
    })
    .toBe(true);
  const invitation = await readInvitation();

  if (invitation === undefined) {
    throw new Error("The dashboard has no pairing command.");
  }

  execFileSync(agentBinary, ["agent", "pair", invitation], {
    env: inheritedEnvironment({
      FLEETFROG_INSTANCE: "e2e",
      FLEETFROG_CONFIG_DIR: path.join(directory, "paired-agent-config"),
      XDG_DATA_HOME: path.join(directory, "paired-agent-data"),
      XDG_STATE_HOME: path.join(directory, "paired-agent-state"),
    }),
    stdio: "pipe",
  });
  await expect(screen.getByRole("status").filter({ hasText: "is paired" })).toBeVisible();

  const config = Schema.decodeSync(Schema.fromJsonString(Schema.Struct({ machineId: MachineId })))(
    readFileSync(path.join(directory, "paired-agent-config/agent.json"), "utf8"),
  );

  await app.open(`/fleet/${config.machineId}?tab=settings`);
  await expect(screen.getByRole("button", { name: "Rescan", exact: true })).toBeDisabled();
  await expect(purpose).toHaveValue("server");
  await expect(repositories).toBeChecked();
  await expect(sessions).not.toBeChecked();
  await screen.getByRole("button", { name: "Remove machine…", exact: true }).click();
  const dialog = screen.getByRole("dialog");
  await expect(dialog).toContainText("revokes its token");
  await dialog.getByRole("button", { name: "Remove machine", exact: true }).click();
  await expect.poll(async () => (await fleetSnapshot()).machines.length).toBe(2);
});
