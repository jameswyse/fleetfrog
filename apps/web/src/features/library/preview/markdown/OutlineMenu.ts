import { TableOfContents } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";

import type { Html } from "effect/ui/html";

import type { DocumentHeading } from "../../../markdown/documentHeadings.ts";

const fewestHeadings = 4;
const shortestDocument = 2_000;

export const needsOutline = (headings: ReadonlyArray<DocumentHeading>, size: number) =>
  headings.length >= fewestHeadings && size >= shortestDocument;

const indents = ["ps-3", "ps-7", "ps-11", "ps-15"] as const;

export function OutlineMenu<M>(
  h: Html.H<M>,
  {
    headings,
    open,
    onOpenChange,
    triggerClass,
  }: {
    readonly headings: ReadonlyArray<DocumentHeading>;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => M;
    readonly triggerClass: string;
  },
) {
  const top = headings.reduce((highest, { level }) => Math.min(highest, level), 6);

  return Menu<M, never>(h, {
    key: "outline",
    label: "Contents",
    open,
    onOpenChange,
    trigger: [Icon(h, TableOfContents)],
    triggerClass,
    content: [
      h.ul.children(
        headings.map(({ level, words, id }) =>
          h.li.key(id).children(
            h.a
              .attrs({ href: `#${id}`, dir: "auto" })
              .on("click", onOpenChange(false))
              .class(`${menuItemClass} ${indents[Math.min(level - top, indents.length - 1)]}`)
              .children(h.span.class("min-w-0 wrap-anywhere").children(words)),
          ),
        ),
      ),
    ],
  });
}
