import { Html } from "effect/ui/html";
import { ChevronDown } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { DestinationDraft } from "./cloneDestinationDraft.ts";

const pathText = "font-mono text-[0.8125rem]";

const rootClass =
  "max-w-[60%] min-w-0 shrink-0 rounded bg-chip @max-[20rem]/destination:w-full @max-[20rem]/destination:max-w-none";

export const destinationRef = Html.ref("Destination", "input");

function folderLabel({ path, status }: Machine["discoveryRoots"][number]) {
  if (status === "Unavailable") {
    return `${path} (unavailable)`;
  }

  return status === "Missing" || status === "NotFolder" ? `${path} (doesn't exist)` : path;
}

export function CloneDestinationField<M>(
  h: Html.H<M>,
  {
    id,
    label,
    machine,
    value,
    suggestedRoot,
    errorId,
    onChange,
    onAcceptFolder,
  }: {
    id: string;
    label: string;
    machine: Machine;
    value: DestinationDraft;
    suggestedRoot: string;
    errorId: string | undefined;
    onChange: (next: DestinationDraft) => M;
    onAcceptFolder: (next: DestinationDraft) => M;
  },
) {
  const roots = machine.discoveryRoots;
  const chosen = roots.find(({ path }) => path === value.root);

  return h.fieldset.class("min-w-0 @container/destination").children(
    h.legend.class("text-ink-muted").children(label),
    h.div
      .class(
        `mt-1 flex min-h-9 items-center rounded-md border bg-canvas ps-1 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-accent @max-[20rem]/destination:flex-wrap @max-[20rem]/destination:p-1 ${errorId !== undefined ? "border-danger" : "field-border border-line"}`,
      )
      .children(
        roots.length > 1
          ? h.span
              .class(
                `relative flex min-h-6 items-center hover:bg-chip-hover has-[select:focus-visible]:outline-2 has-[select:focus-visible]:outline-offset-2 has-[select:focus-visible]:outline-accent ${rootClass}`,
              )
              .children(
                h.span
                  .attr("aria-hidden", "true")
                  .class(`min-w-0 py-0.5 ps-1.5 pe-5 wrap-anywhere text-ink ${pathText}`)
                  .children(chosen === undefined ? value.root : folderLabel(chosen)),
                h.select
                  .attrs({ "aria-label": "Repository folder", "aria-describedby": errorId })
                  .value(value.root)
                  .on("change", ({ value: root }) => onChange({ ...value, root }))
                  .class("absolute inset-0 size-full opacity-0")
                  .children(
                    roots.map((root) =>
                      h.option.key(root.path).attr("value", root.path).children(folderLabel(root)),
                    ),
                  ),
                Icon(
                  h,
                  ChevronDown,
                  "pointer-events-none absolute end-1 top-1/2 size-3.5 -translate-y-1/2 text-ink",
                ),
              )
          : h.span
              .class(`wrap-anywhere px-1.5 py-0.5 text-ink ${pathText} ${rootClass}`)
              .children(value.root),
        h.span.attr("aria-hidden", "true").class(`px-0.5 text-ink-muted ${pathText}`).children("/"),
        h.input
          .ref(destinationRef.at(id))
          .attrs({
            id,
            "aria-label": `New folder inside ${value.root}`,
            "aria-invalid": errorId !== undefined ? "true" : undefined,
            "aria-describedby": errorId,
            autocomplete: "off",
            spellcheck: "false",
          })
          .value(value.name)
          .on("input", ({ value: name }) => onChange({ ...value, name }))
          .class(`min-w-0 flex-1 bg-transparent py-1.5 pe-2.5 ${pathText} outline-hidden`),
      ),
    roots.length === 1 &&
      value.root !== suggestedRoot &&
      Button(h, {
        size: "compact",
        className: "mt-2 max-w-full",
        onPress: onAcceptFolder({ ...value, root: suggestedRoot }),
      }).children(h.span.class("truncate").children(`Use ${suggestedRoot}`)),
  );
}
