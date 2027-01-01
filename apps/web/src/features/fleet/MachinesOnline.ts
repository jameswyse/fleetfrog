import { AppRoute } from "#/app/routes.ts";
import { plural } from "#/ui/plural.ts";
import { machineLabel, type Machine } from "@fleetfrog/protocol/domain/fleet";

import { statFigure, statSuffix } from "./statFigure.ts";

import type { Html } from "effect/ui/html";

const isOnline = ({ connection }: Machine) => connection._tag === "Online";

export function MachinesOnline<M>(h: Html.H<M>, machines: ReadonlyArray<Machine>) {
  const online = machines.filter(isOnline).length;

  return h.div
    .class(
      "max-md:pe-[134px] max-[365px]:pe-[120px] @max-[15rem]:pe-0 md:w-[clamp(8.5rem,15vw,15rem)] md:shrink-0",
    )
    .children(
      h.h2.class("sr-only").children(`${online} of ${plural(machines.length, "machine")} online`),
      h.div.attr("aria-hidden", "true").children(
        h.div
          .class(
            "flex items-center text-xs leading-[1.0625rem] font-medium whitespace-nowrap md:text-sm xl:min-h-4.5",
          )
          .children("Machines online"),
        h.div
          .class(statFigure)
          .children(
            String(online),
            h.span.class("ms-[.3em] " + statSuffix).children(`of ${machines.length}`),
          ),
        h.div.class("mt-2.5 flex h-6").children(
          machines.map((machine) => {
            const up = isOnline(machine);

            return h.a
              .key(machine.id)
              .attrs({
                href: AppRoute.Machine.href({ params: { machineId: machine.id } }),
                tabindex: "-1",
                title: `${machineLabel(machine)}: ${up ? "online" : "offline"}`,
              })
              .class(
                "group/bar flex min-w-0 max-w-2 flex-1 items-end pointer-coarse:pointer-events-none",
              )
              .children(
                h.span.class(
                  "w-[65%] rounded-[1px] group-hover/bar:opacity-70 " +
                    (up ? "h-full bg-clean" : "h-2/5 bg-ink-muted"),
                ),
              );
          }),
        ),
      ),
    );
}
