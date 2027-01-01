import { randomUUID } from "node:crypto";

import { test } from "@e2e-dev/web";
import { expect } from "e2e";
import { Effect } from "effect";

import { machineLabel } from "../../packages/protocol/src/domain/fleet.ts";
import { MachineGroupId } from "../../packages/protocol/src/domain/machineGroup.ts";
import { startDemoHub } from "../../tools/demo/demoHub.ts";
import { dashboardUrl, withDashboard } from "../../tools/e2e/dashboard.ts";
import { fleetSnapshot } from "./testFleet.ts";

const groups = ["Cloud", "Homelab", "Workstations"].map((name) => ({
  id: MachineGroupId.make(randomUUID()),
  name,
  color: null,
  icon: null,
}));

test("[deterministic] phone fleet stats expose every machine with one keyboard stop", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  try {
    await browser.setViewport({ width: 390, height: 844 });
    await browser.goto(`${hub.url}/fleet`);
    const stats = screen.getByRole("region", { name: "Fleet stats" });
    await expect(stats).toContainText("Compute");
    await expect(stats).toContainText("Memory");
    await expect(stats).toContainText("Disk");
    await expect(stats).toContainText("8 of 8 machines online");
    const bars = stats.getByRole("link");
    await expect(bars).toHaveCount(8);
    await expect(bars.first()).toHaveAttribute("tabindex", "0");
    await bars.first().press("ArrowRight");
    await expect(bars.nth(1)).toBeFocused();
    await expect(bars.first()).toHaveAttribute("tabindex", "-1");
    await expect(bars.nth(1)).toHaveAttribute("data-active", "");
    await bars.nth(1).press("Escape");
    await expect(bars.nth(1)).not.toHaveAttribute("data-active", "");
  } finally {
    await hub.close();
  }
});

test("[deterministic] a phone shows live machine readings together above the selected chart", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  try {
    await browser.setViewport({ width: 390, height: 844 });
    await browser.goto(`${hub.url}/fleet`);
    await screen.getByRole("link", { name: "MacBook Pro", exact: true }).click();
    const performance = screen.getByRole("region", { name: "Performance" });
    await expect(performance.getByRole("button", { name: /^CPU,/ })).toBeVisible();
    await expect(performance.getByRole("button", { name: /^Memory,/ })).toBeVisible();
    await expect(performance.getByRole("button", { name: /^CPU temperature,/ })).toBeVisible();
    const gpu = performance.getByRole("button", { name: /^GPU,/ });
    await gpu.click();
    await expect(gpu).toHaveAttribute("aria-pressed", "true");
    await expect(performance.getByRole("slider", { name: "GPU over time" })).toBeAttached();
    const network = performance.getByRole("button", { name: /^Network,/ });
    await network.click();
    await expect(network).toHaveAttribute("aria-pressed", "true");
    await expect(performance.getByRole("slider", { name: "Network over time" })).toBeAttached();
    await browser.setViewport({ width: 320, height: 844 });
    await browser.evaluate(`document.documentElement.style.fontSize = "200%"`);
    await expect
      .poll(() => browser.evaluate<number>("document.documentElement.scrollWidth"))
      .toBe(320);
  } finally {
    await hub.close();
  }
});

test("[deterministic] Escape returns from group icons before closing View options", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  try {
    await browser.goto(hub.url + "/fleet");
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    await button("View options").click();
    await screen.getByRole("tab", { name: "Groups" }).click();
    await button("New group").click();
    const trigger = button("Group icon");
    await trigger.press("Enter");
    await expect(button("Back to group")).toBeFocused();
    await screen.getByRole("tab", { name: "Logos" }).click();
    await browser.setViewport({ width: 844, height: 390 });
    const logos = screen.getByRole("searchbox", { name: "Search logos" });
    const first = screen.getByRole("radio", { name: "FleetFrog", exact: true });
    await expect(first).toBeVisible();
    await logos.press("Tab");
    await expect(first).toBeFocused();
    await browser.keyboard.press("PageDown");
    await browser.keyboard.press("PageDown");
    await expect(screen.getByRole("radiogroup", { name: "Logos" })).toBeInViewport({ ratio: 1 });
    await browser.keyboard.press("Home");
    await expect(first).toBeFocused();
    await expect(logos).toBeInViewport({ ratio: 1 });
    await expect(button("Apply")).toBeInViewport({ ratio: 1 });
    await browser.evaluate('document.documentElement.style.fontSize = "150%"');
    await logos.press("Tab");
    await expect(first).toBeFocused();
    await browser.keyboard.press("PageDown");
    await expect(first).not.toBeFocused();
    await expect(browser.locator('label:has(input[type="radio"]:focus)')).toBeInViewport({
      ratio: 1,
    });
    await browser.evaluate('document.documentElement.style.fontSize = ""');
    await logos.fill("docker");
    const docker = screen.getByRole("radio", { name: "Docker", exact: true });
    await docker.press("Space");
    await expect(docker).toBeChecked();
    await docker.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(button("Delete group")).toBeInViewport({ ratio: 1 });
    await trigger.click();
    await expect(docker).toBeChecked();
    await browser.setViewport({ width: 1280, height: 680 });
    await screen.getByRole("tab", { name: "Symbols" }).click();
    const search = screen.getByRole("searchbox", { name: "Search icons" });
    await search.fill("arrow");
    await search.press("Tab");
    const results = screen.getByRole("dialog").getByRole("radio");
    await expect(results.first()).toBeFocused();
    await browser.keyboard.press("ArrowUp");
    await expect(search).toBeInViewport({ ratio: 1 });
    await expect(results.last()).toBeFocused();

    const visible = await browser.evaluate(`() => {
      const tile = document.activeElement.closest("label");
      const bounds = tile.getBoundingClientRect();
      const grid = tile.parentElement.getBoundingClientRect();
      return bounds.top >= grid.top && bounds.bottom <= grid.bottom;
    }`);

    expect(visible).toBe(true);
    await button("Back to group").click();
    await expect(trigger).toBeFocused();
    await trigger.press("Escape");
    await expect(screen.getByRole("dialog")).toBeHidden();
  } finally {
    await hub.close();
  }
});

test("[deterministic] a group let go outside the list in View options moves to its start or end", async ({
  app,
  screen,
}) => {
  await withDashboard(dashboardUrl(), (client) =>
    Effect.forEach(groups, (group) => client.SaveMachineGroup({ group, machines: [] })),
  );

  try {
    await app.open("/fleet");
    await screen.getByRole("button", { name: "View options" }).click();
    await screen.getByRole("tab", { name: "Groups" }).click();

    const dialog = screen.getByRole("dialog", { name: "View options" });
    const first = dialog.getByRole("listitem").first();
    await expect(first).toContainText("Cloud");

    await dialog
      .getByRole("button", { name: "Move Workstations" })
      .dragTo(dialog.getByRole("heading", { name: "View options" }));
    await expect(first).toContainText("Workstations");

    await dialog
      .getByRole("button", { name: "Move Workstations" })
      .dragTo(dialog.getByRole("button", { name: "Cancel" }));
    await expect(dialog.getByRole("list").first().getByRole("listitem").last()).toContainText(
      "Workstations",
    );
    await expect(first).toContainText("Cloud");
  } finally {
    await withDashboard(dashboardUrl(), (client) =>
      Effect.forEach(groups, ({ id }) => client.DeleteMachineGroup({ groupId: id })),
    );
  }
});

test("[deterministic] groups reordered from the machine list stay in order, a machine dragged to another group stays there, and closing a dialog from its menu returns to it", async ({
  app,
  browser,
  screen,
}) => {
  const [cloud, homelab] = groups;
  const { machines } = await fleetSnapshot();

  const [open, dragged] = ["E2E machine", "E2E clone machine"].map((name) =>
    machines.find((machine) => machineLabel(machine) === name),
  );

  if (!cloud || !homelab || !open || !dragged) {
    throw new Error("This test needs two groups and both paired machines.");
  }

  await withDashboard(dashboardUrl(), (client) =>
    Effect.all([
      client.SaveMachineGroup({ group: cloud, machines: [open.id] }),
      client.SaveMachineGroup({ group: homelab, machines: [dragged.id] }),
    ]),
  );

  const groupOrder = async () => (await fleetSnapshot()).groups.map(({ name }) => name);

  const groupOf = async () =>
    (await fleetSnapshot()).machines.find(({ id }) => id === dragged.id)?.groupId;

  try {
    await app.open(`/fleet/${open.id}`);
    const sidebar = screen.getByRole("navigation", { name: "Machines", exact: true });
    const list = sidebar.getByRole("button", { name: "Machine list" });
    await expect(sidebar).toBeVisible();

    if (await list.isVisible()) {
      await list.click();
    }

    const row = sidebar.getByRole("link", { name: "E2E clone machine", exact: true });
    const homelabHeading = sidebar.getByRole("button", { name: /^Homelab/ });
    await homelabHeading.click();
    await expect(row).toBeHidden();
    await browser.reload();
    await expect(sidebar).toBeVisible();

    if (await list.isVisible()) {
      await list.click();
    }

    await expect(homelabHeading).toHaveAttribute("aria-expanded", "false");
    await homelabHeading.click();
    await expect(row).toBeVisible();

    await sidebar.getByRole("button", { name: /^Cloud/ }).press("Shift+F10");
    await screen.getByRole("menuitem", { name: "Manage groups" }).click();
    const groupsDialog = screen.getByRole("dialog", { name: "View options" });

    await groupsDialog
      .getByRole("button", { name: "Move Homelab" })
      .dragTo(groupsDialog.getByRole("heading", { name: "View options" }));
    await expect(groupsDialog.getByRole("listitem").first()).toContainText("Homelab");
    await groupsDialog.getByRole("button", { name: "Apply", exact: true }).click();
    await expect.poll(groupOrder).toEqual(["Homelab", "Cloud"]);
    await expect(groupsDialog).toBeHidden();
    await expect(sidebar.getByRole("button", { name: /^(Homelab|Cloud)/ }).first()).toContainText(
      "Homelab",
    );

    await row.dragTo(sidebar.getByRole("button", { name: /^Cloud/ }));
    await expect(sidebar.getByRole("button", { name: /^Homelab/ })).toBeHidden();
    await expect.poll(groupOf).toBe(cloud.id);
    await expect(screen.getByRole("heading", { name: "E2E machine", exact: true })).toBeVisible();

    await row.press("Shift+F10");
    await screen.getByRole("menuitem", { name: "Remove machine…" }).click();
    await expect(screen.getByRole("dialog")).toBeVisible();
    await screen.getByRole("dialog").press("Escape");
    await expect(screen.getByRole("dialog")).toBeHidden();
    await expect(row).toBeFocused();
  } finally {
    await withDashboard(dashboardUrl(), (client) =>
      Effect.forEach([cloud, homelab], ({ id }) => client.DeleteMachineGroup({ groupId: id })),
    );
  }
});

test("[deterministic] a group heading and a machine dragged in Fleet stay where they were dropped", async ({
  app,
  screen,
}) => {
  const [cloud, homelab] = groups;
  const { machines } = await fleetSnapshot();

  const [first, dragged] = ["E2E machine", "E2E clone machine"].map((name) =>
    machines.find((machine) => machineLabel(machine) === name),
  );

  if (!cloud || !homelab || !first || !dragged) {
    throw new Error("This test needs two groups and both paired machines.");
  }

  await withDashboard(dashboardUrl(), (client) =>
    Effect.all([
      client.SaveMachineGroup({ group: cloud, machines: [first.id] }),
      client.SaveMachineGroup({ group: homelab, machines: [dragged.id] }),
    ]),
  );

  try {
    await app.open("/fleet");
    const main = screen.getByRole("main");

    const heading = (name: string) =>
      main.getByRole("heading", { name: new RegExp(`^${RegExp.escape(name)}`) });

    await heading("Homelab").dragTo(heading("Cloud"));
    await expect
      .poll(async () => (await fleetSnapshot()).groups.map(({ name }) => name))
      .toEqual(["Homelab", "Cloud"]);
    await expect(main.getByRole("heading", { name: /^(Cloud|Homelab)/ }).first()).toContainText(
      "Homelab",
    );

    await main
      .getByRole("link", { name: "E2E clone machine", exact: true })
      .dragTo(heading("Cloud"));
    await expect
      .poll(
        async () => (await fleetSnapshot()).machines.find(({ id }) => id === dragged.id)?.groupId,
      )
      .toBe(cloud.id);
    await expect(screen.getByRole("heading", { name: "Fleet", exact: true })).toBeVisible();
  } finally {
    await withDashboard(dashboardUrl(), (client) =>
      Effect.forEach([cloud, homelab], ({ id }) => client.DeleteMachineGroup({ groupId: id })),
    );
  }
});

test("[deterministic] a machine leaves Repos while its features are off, and returns with its folders", async ({
  app,
  screen,
}) => {
  const name = "E2E clone machine";

  const current = async () => {
    const { machines, repositories } = await fleetSnapshot();
    const machine = machines.find((each) => machineLabel(each) === name);

    if (machine === undefined) {
      throw new Error(`${name} isn't paired.`);
    }

    return {
      id: machine.id,
      folders: machine.discoveryRoots.map(({ path }) => path),
      copies: repositories.flatMap(({ checkouts }) =>
        checkouts.filter(({ machineId }) => machineId === machine.id),
      ).length,
    };
  };

  const { id, folders, copies } = await current();
  expect(copies).toBeGreaterThan(0);
  const repositories = screen.getByRole("switch", { name: "Repositories", exact: true });
  const sessions = screen.getByRole("switch", { name: "Agent sessions", exact: true });
  const folder = screen.getByRole("textbox", { name: "New repository folder" });
  const tabs = screen.getByRole("navigation", { name: "Machine", exact: true });
  const counts = screen.getByText(/^\d+ repos?$|^No repos$/);

  const cloneColumn = screen.getByRole("button", {
    name: new RegExp(`^${RegExp.escape(name)}, online(?:, ECM)?$`),
  });

  try {
    await app.open("/fleet");
    const view = screen.getByRole("button", { name: "View options" });
    await view.click();
    const details = screen.getByRole("switch", { name: "More details" });

    if (await details.isVisible()) {
      await expect(counts).toHaveCount(0);
      await details.click();
    }

    await screen.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(counts).toHaveCount(2);
    await app.open("/repos/grid");
    await expect(cloneColumn).toHaveCount(1);

    await app.open(`/fleet/${id}?tab=settings`);
    await expect(folder).toBeVisible();
    await repositories.click();
    await sessions.click();
    await expect(folder).toBeHidden();
    await expect(tabs.getByRole("link")).toHaveText(["Overview", "Disk", "Settings"]);
    await expect.poll(current).toEqual({ id, folders: [], copies: 0 });

    await app.open("/fleet");
    await expect(screen.getByRole("link", { name, exact: true })).toBeVisible();
    await expect(counts).toHaveCount(1);
    await app.open("/repos/grid");
    await expect(screen.getByRole("button", { name: "E2E machine, online" })).toHaveCount(1);
    await expect(cloneColumn).toHaveCount(0);

    await app.open(`/fleet/${id}?tab=settings`);
    await repositories.click();
    await expect(folder).toBeVisible();
    await expect.poll(current).toEqual({ id, folders, copies });
  } finally {
    await withDashboard(dashboardUrl(), (client) =>
      Effect.forEach(["repositories", "sessions"] as const, (feature) =>
        client.SetMachineFeature({ machineId: id, feature, enabled: true }),
      ),
    );
  }
});
