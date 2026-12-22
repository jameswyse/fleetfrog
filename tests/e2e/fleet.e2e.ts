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

test("[deterministic] a group dragged onto the first one, or past the list, becomes the first", async ({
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
    const handle = (name: string) => dialog.getByRole("button", { name: `Move ${name}` });
    const first = dialog.getByRole("listitem").first();
    await expect(first).toContainText("Cloud");

    await handle("Workstations").dragTo(handle("Cloud"));
    await expect(first).toContainText("Workstations");

    await handle("Homelab").dragTo(dialog.getByRole("heading", { name: "Manage groups" }));
    await expect(first).toContainText("Homelab");
  } finally {
    await withDashboard(dashboardUrl(), (client) =>
      Effect.forEach(groups, ({ id }) => client.DeleteMachineGroup({ groupId: id })),
    );
  }
});
