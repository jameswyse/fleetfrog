import { Button } from "#/ui/Button.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";

import { EnablePermission, managed } from "../settings/agents/EnablePermission.ts";
import { machineProblems } from "./t3ProjectCopy.ts";

import type { Html } from "effect/ui/html";

import type { T3ProjectsPlan } from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const tile = "md:rounded-xl md:border md:border-line md:bg-surface";

export function machineProblemList<M>(
  h: Html.H<M>,
  { machines }: T3ProjectsPlan,
  {
    known,
    checking,
    onCheckAgain,
  }: { readonly known: readonly Machine[]; readonly checking: boolean; readonly onCheckAgain: M },
) {
  const allows = (machineId: string) =>
    known.some(({ id, allowsT3Projects }) => id === machineId && allowsT3Projects);

  const missing = machines.flatMap(({ machineId, label, problem }) => {
    const turnedOn = checking && problem === "NotAllowed" && allows(machineId);

    return problem && !turnedOn ? { machineId, label, problem } : [];
  });

  if (missing.length === 0) {
    return null;
  }

  const items = missing.map(({ machineId, label, problem }) => {
    const machine = known.find(({ id }) => id === machineId);

    if (problem === "NotAllowed" && machine && managed(machine) && !allows(machineId)) {
      return h.li
        .key(machineId)
        .class(tile, "px-3 py-2 wrap-anywhere sm:px-4")
        .children(
          EnablePermission(h, {
            key: "allow-" + machineId,
            props: {
              machine,
              tier: "t3-projects",
              row: true,
              short: {
                off: machineProblems.NotAllowed,
                consequence:
                  "FleetFrog can create, change and archive T3 Code projects there, including which folders their agents can use.",
              },
            },
          }),
        );
    }

    return h.li
      .key(machineId)
      .class(tile, "space-y-1 px-3 py-3 wrap-anywhere sm:px-4")
      .children(
        h.p.class("font-medium").children(
          MachineLabel(h, {
            key: "left-out-" + machineId,
            id: machineId,
            machines: known,
            name: label,
          }),
        ),
        h.p.class("text-ink-muted").children(machineProblems[problem]),
        problem === "NotAllowed" &&
          h.p
            .class("text-ink-muted")
            .children(
              "Run ",
              h.code.class("select-all").children("fleetfrog agent allow t3-projects"),
              " on it.",
            ),
      );
  });

  return h.section
    .attr("aria-labelledby", "t3-machines-left-out")
    .class("space-y-2 [&_button]:scroll-mb-28")
    .children(
      h.div
        .class("flex items-center gap-3 max-md:justify-between")
        .children(
          h.h2.attr("id", "t3-machines-left-out").class("font-semibold").children("Not included"),
          Button(h, { className: "max-md:min-h-11", onPress: onCheckAgain }).children(
            "Check again",
          ),
        ),
      h.ul
        .class(
          "max-md:divide-y max-md:divide-line max-md:rounded-xl max-md:border max-md:border-line max-md:bg-surface md:grid md:grid-cols-[repeat(auto-fill,minmax(20rem,1fr))] md:gap-3",
        )
        .children(items),
    );
}
