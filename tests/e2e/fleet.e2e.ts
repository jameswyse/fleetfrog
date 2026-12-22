import { randomUUID } from "node:crypto";

import { test } from "@e2e-dev/web";
import { expect } from "e2e";
import { Effect } from "effect";

import { MachineGroupId } from "../../packages/protocol/src/domain/machineGroup.ts";
import { dashboardUrl, withDashboard } from "../../tools/e2e/dashboard.ts";

const groups = ["Cloud", "Homelab", "Workstations"].map((name) => ({
  id: MachineGroupId.make(randomUUID()),
  name,
  color: null,
  icon: null,
}));

test("[deterministic] a group let go outside the list in Manage groups moves to its start or end", async ({
  app,
  screen,
}) => {
  await withDashboard(dashboardUrl(), (client) =>
    Effect.forEach(groups, (group) => client.SaveMachineGroup({ group, machines: [] })),
  );

  try {
    await app.open("/fleet");
    await screen.getByRole("button", { name: "Manage groups" }).click();
    const dialog = screen.getByRole("dialog", { name: "Manage groups" });
    const first = dialog.getByRole("listitem").first();
    await expect(first).toContainText("Cloud");

    await dialog
      .getByRole("button", { name: "Move Workstations" })
      .dragTo(dialog.getByRole("heading", { name: "Manage groups" }));
    await expect(first).toContainText("Workstations");

    await dialog
      .getByRole("button", { name: "Move Workstations" })
      .dragTo(dialog.getByRole("button", { name: "New group" }));
    await expect(dialog.getByRole("listitem").last()).toContainText("Workstations");
    await expect(first).toContainText("Cloud");
  } finally {
    await withDashboard(dashboardUrl(), (client) =>
      Effect.forEach(groups, ({ id }) => client.DeleteMachineGroup({ groupId: id })),
    );
  }
});
