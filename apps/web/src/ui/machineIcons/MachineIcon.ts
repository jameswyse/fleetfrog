import { Component } from "effect/ui";
import { Box, Server, type IconNode } from "lucide";

import { groupSymbols } from "../groupSymbols.ts";
import { HostIcon, Icon } from "../Icon.ts";
import { deviceGlyphs } from "./devices.ts";
import { shownIcon, type ShownIcon } from "./shownIcon.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { GitHost } from "../gitHost.ts";

const LazySymbol = Component.lazy("SymbolIcon", () =>
  import("./SymbolIcon.ts").then((module) => module.SymbolIcon),
);

export function LucideSymbol<M>(
  h: Html.H<M>,
  { key, name, className }: { key: string; name: string; className: string },
) {
  const symbol = name === "box" ? Box : groupSymbols.get(name);

  if (symbol) {
    return Icon(h, symbol, className);
  }

  return LazySymbol(h, {
    key,
    props: { name, className },
    fallback: ({ _tag }) =>
      _tag === "Failure"
        ? Icon(h, Server, className)
        : h.span.class("block size-4 shrink-0 " + className),
  });
}

function Picture<M>(h: Html.H<M>, src: string, className: string) {
  return h.img.attrs({ src, alt: "", draggable: "false" }).class("object-contain " + className);
}

export function MachineGlyph<M>(
  h: Html.H<M>,
  { key, machine, className = "" }: { key: string; machine: Machine; className?: string },
) {
  const icon = shownIcon(machine);

  switch (icon._tag) {
    case "Device": {
      const glyph = deviceGlyphs[icon.name];

      return glyph
        ? Icon(h, glyph, className)
        : Picture(h, "/icons/devices/" + icon.name + ".svg", "size-4 shrink-0 " + className);
    }

    case "Symbol":
      return LucideSymbol(h, { key, name: icon.name, className });
    case "Logo":
      return Picture(
        h,
        `/icons/logos/${icon.name}.svg`,
        "size-4 shrink-0 rounded-[3px] bg-logo-tile p-px",
      );
    case "Image":
      return Picture(h, `/machine-icons/${icon.id}`, "size-4 shrink-0 rounded-[3px]");

    default: {
      const _exhaustive: never = icon;

      return _exhaustive;
    }
  }
}

const tile = "mx-auto grid aspect-square h-full place-items-center rounded-[24%]";

export function IconArt<M>(
  h: Html.H<M>,
  {
    key,
    icon,
    className,
  }: {
    key: string;
    icon: ShownIcon | { _tag: "Host"; host: GitHost } | { _tag: "Integration"; node: IconNode };
    className: string;
  },
) {
  const frame = h.span
    .attr("aria-hidden", "true")
    .class("block aspect-5/4 shrink-0 select-none " + className);

  const logoTile = (mark: View.Content<M>) =>
    frame.children(h.span.class(tile + " border border-line bg-logo-tile").children(mark));

  switch (icon._tag) {
    case "Device":
      return frame.children(Picture(h, `/icons/devices/${icon.name}.svg`, "size-full"));
    case "Symbol":
      return frame.children(
        h.span
          .class(tile + " bg-accent-soft text-accent-text")
          .children(LucideSymbol(h, { key, name: icon.name, className: "size-[58%]" })),
      );
    case "Host":
      return logoTile(HostIcon(h, icon.host, "size-[70%]"));
    case "Integration":
      return logoTile(Icon(h, icon.node, "size-[70%] text-(color:--neutral-18)"));
    case "Logo":
      return logoTile(Picture(h, `/icons/logos/${icon.name}.svg`, "size-[70%]"));
    case "Image":
      return frame.children(
        Picture(h, `/machine-icons/${icon.id}`, "mx-auto aspect-square h-full rounded-[18%]"),
      );

    default: {
      const _exhaustive: never = icon;

      return _exhaustive;
    }
  }
}

export function MachineArt<M>(
  h: Html.H<M>,
  {
    key,
    machine,
    className,
  }: { key: string; machine: Pick<Machine, "customIcon" | "info">; className: string },
) {
  return IconArt(h, { key, icon: shownIcon(machine), className });
}
