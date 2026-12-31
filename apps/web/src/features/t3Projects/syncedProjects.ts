import { MachineLabel, type PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";
import { ProjectLabel } from "#/ui/ProjectLabel.ts";

import { changeDetails } from "./planRows.ts";

import type { Html } from "effect/ui/html";

import type { T3SyncReview } from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";

export function syncedProjects<M>(
  h: Html.H<M>,
  { projects, machines: labels }: Pick<T3SyncReview, "projects" | "machines">,
  machines: readonly PicturedMachine[],
) {
  return h.ul.class("divide-y divide-line").children(
    projects.map(({ projectId, name, icon, color, machines: changed }) =>
      h.li
        .key(projectId)
        .class("space-y-2 py-2.5")
        .children(
          h.span
            .class("block font-semibold")
            .children(ProjectLabel(h, projectId, { name, icon, group: { color }, wraps: true })),
          h.ul.class("space-y-2").children(
            changed.map(({ machineId, changes }) =>
              h.li.key(machineId).children(
                h.span.class("text-ink-muted").children(
                  MachineLabel(h, {
                    key: projectId + machineId,
                    id: machineId,
                    machines,
                    name: labels.find((each) => each.machineId === machineId)?.label ?? "a machine",
                  }),
                ),
                h.ul
                  .class("mt-1 space-y-1.5")
                  .children(
                    changes.map((change, index) =>
                      h.li
                        .key("key" in change ? change.key : String(index))
                        .children(changeDetails(h, change)),
                    ),
                  ),
              ),
            ),
          ),
        ),
    ),
  );
}
