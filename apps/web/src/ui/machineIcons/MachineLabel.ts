import { machineLabel, type Machine } from "@fleetfrog/protocol/domain/fleet";

import { MachineArt } from "./MachineIcon.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export type PicturedMachine = Pick<Machine, "id" | "customIcon" | "info">;

export function MachineLabel<M>(
  h: Html.H<M>,
  options: { readonly key: string; readonly layout?: "cell" | "heading" } & (
    | { readonly machine: Machine }
    | { readonly machine: PicturedMachine; readonly name: string }
    | {
        readonly id: string | null;
        readonly machines: readonly PicturedMachine[];
        readonly name: string | View.Children<M, never>;
      }
  ),
) {
  const { key, layout } = options;

  const machine =
    "machine" in options
      ? options.machine
      : options.machines.find((other) => other.id === options.id);

  const name = "name" in options ? options.name : machineLabel(options.machine);

  const picture =
    machine &&
    MachineArt(h, {
      key: "machine-" + key,
      machine,
      className: layout === "cell" ? "w-6" : "w-4.5",
    });

  if (layout === "heading") {
    return h.span
      .class("flex flex-col items-center gap-1")
      .children(picture, h.span.class("line-clamp-2 wrap-anywhere").children(name));
  }

  return layout === "cell"
    ? h.span
        .class("flex min-w-0 items-center gap-2")
        .children(picture, h.span.class("truncate").children(name))
    : h.span.children(
        picture &&
          h.span.key("picture").class("me-2 inline-block align-text-bottom").children(picture),
        name,
      );
}
