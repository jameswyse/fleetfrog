import { Effect, Redacted, Schema, Stream } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ChevronDown, BrushCleaning, X } from "lucide";

import { EnablePermission, managed } from "#/features/settings/agents/EnablePermission.ts";
import { Button } from "#/ui/Button.ts";
import { CopyButton } from "#/ui/CopyButton.ts";
import { DialogFrame } from "#/ui/DialogFrame.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { plural } from "#/ui/plural.ts";
import { cleanupKey } from "@fleetfrog/protocol/domain/containerCleanup";
import { Machine } from "@fleetfrog/protocol/domain/fleet";

import { toolClass } from "../overview/overviewMenus.ts";
import {
  Clean,
  CleanupEvent,
  Source,
  Plan,
  Results,
  freedSpace,
  keyOf,
  plan,
  selection,
} from "./cleanContainers.ts";
import { cleanupLabels, cleanupRow, cleanupSize } from "./cleanupDetails.ts";

const partialSelection = Mount.make(
  "PartialSelection",
  { args: { mixed: Schema.Boolean } },
  (input: HTMLInputElement, _args, changes) =>
    Stream.runForEach(changes, ({ mixed }) =>
      Effect.sync(() => {
        input.indeterminate = mixed;
      }),
    ).pipe(Effect.as(Component.noop)),
);

const heading = Html.ref("Docker clean-up", "h2");
const permission = "fleetfrog agent allow container-cleanup";

const Message = UiSchema.TaggedEnum({
  Open: {},
  Close: {},
  Clear: {},
  Toggle: { keys: Schema.Array(Schema.String), reveal: Schema.optionalKey(Schema.String) },
  Expand: { key: Schema.String },
  Submit: {},
  Updated: { event: CleanupEvent },
});

type H = Html.H<typeof Message.Type>;

function machineHeading(h: H, machines: readonly Machine[], id: string, name: string) {
  return h.h3
    .class("section-heading flex min-h-10 items-center gap-2 px-3 py-2 font-semibold wrap-anywhere")
    .children(MachineLabel(h, { key: id, id, machines, name }));
}

function report(
  h: H,
  machines: readonly Machine[],
  results: typeof Results.Type,
  freed: string | null,
) {
  const all = results.flatMap((host) => host.outcomes);
  const deleted = all.filter((row) => !row.problem);

  return [
    h.div
      .class("flex flex-wrap items-baseline justify-between gap-2 font-semibold")
      .children(
        h.p.class("text-base").children("Deleted " + plural(deleted.length, "item") + "."),
        freed && h.span.class("tabular-nums").children(freed),
      ),
    ...results.map(({ machine, name, outcomes }) =>
      h.section
        .key(machine)
        .class("overflow-hidden rounded-lg border border-line")
        .children(
          machineHeading(h, machines, machine, name),
          outcomes.map(({ item, problem }) =>
            h.div
              .key(cleanupKey(item))
              .class("flex flex-wrap items-center gap-x-3 border-t border-line px-3 py-2")
              .children(
                ...cleanupRow(h, item),
                problem
                  ? h.p.class("w-full text-danger wrap-anywhere").children(problem)
                  : h.span.class("text-clean").children("Deleted"),
              ),
          ),
        ),
    ),
  ];
}

export const ContainerCleanup = Html.component({
  name: "ContainerCleanup",
  props: Schema.Struct({ machines: Schema.Array(Machine), sources: Schema.Array(Source) }),
  model: Schema.Struct({
    review: Schema.NullOr(Plan),
    selected: Schema.Array(Schema.String),
    expanded: Schema.Array(Schema.String),
    results: Schema.NullOr(Results),
    processed: Schema.NullOr(Schema.Int),
  }),
  message: Message,
})
  .make({
    init: () => ({ review: null, selected: [], expanded: [], results: null, processed: null }),
    update: {
      Open: ($) => {
        const review = plan($.props.sources);

        const selected = review.flatMap(({ machine, items }) =>
          items
            .filter(
              (item) =>
                (item.kind === "images" && item.origin === "registry") || item.kind === "networks",
            )
            .map((item) => keyOf(machine, item)),
        );

        return $.evolve({ review, selected, expanded: [], results: null });
      },
      Close: ($) =>
        $.model.processed !== null
          ? $.model
          : $.evolve({ review: null, results: null, selected: [] }),
      Clear: ($) => $.evolve({ selected: [] }),
      Expand: ($, { key }) =>
        $.evolve({
          expanded: $.model.expanded.includes(key)
            ? $.model.expanded.filter((id) => id !== key)
            : [...$.model.expanded, key],
        }),
      Toggle: ($, { keys, reveal }) => {
        const selected = new Set($.model.selected);
        const remove = keys.every((key) => selected.has(key));

        for (const key of keys) {
          if (remove) {
            selected.delete(key);
          } else {
            selected.add(key);
          }
        }

        const { expanded } = $.model;

        return $.evolve({
          selected: [...selected],
          expanded:
            reveal && !remove && !expanded.includes(reveal) ? [...expanded, reveal] : expanded,
        });
      },
      Submit: ($) => {
        const { review, selected, processed, results } = $.model;

        if (!review || !selected.length || processed !== null || results) {
          return $.model;
        }

        return $.evolve({ processed: 0 }).run(
          Command.map(
            Clean.make({ selected: selection(review, selected), current: plan($.props.sources) }),
            (event) => Message.Updated({ event }),
          ),
        );
      },
      Updated: ($, { event }) =>
        CleanupEvent.match(event, {
          Processed: () => $.evolve({ processed: ($.model.processed ?? 0) + 1 }),
          Finished: ({ results }) =>
            $.evolve({ results, processed: null }).run(
              HtmlCommand.focus(heading, () => Component.noop),
            ),
        }),
    },
    view: (h, { review, selected, expanded, results, processed }) => {
      const busy = processed !== null;
      const incomplete = review?.filter((host) => host.unmeasured.length) ?? [];
      const { machines, sources } = h.props;
      const hosts = review?.filter((host) => host.items.length) ?? [];
      const chosen = new Set(selected);
      const chosenItems = selection(hosts, selected).flatMap((host) => host.items);
      const volumes = chosenItems.filter((item) => item.kind === "volumes");
      const containers = chosenItems.some((item) => item.kind === "containers");
      const denied = sources.filter((host) => !host.inventory && !host.unavailable);

      const remote = machines.filter(
        (machine) => managed(machine) && denied.some((host) => host.machine === machine.id),
      );

      const localOnly = denied.filter(
        (host) => !remote.some((machine) => machine.id === host.machine),
      );

      const added = sources.filter(
        (host) => host.inventory && !review?.some((item) => item.machine === host.machine),
      );

      const size = cleanupSize(chosenItems, "estimate");

      const sections = hosts.map(({ machine, name, items }) =>
        h.section
          .key(machine)
          .class("overflow-hidden rounded-lg border border-line")
          .children(
            machineHeading(h, machines, machine, name),
            Array.from(
              Map.groupBy(items, (item) => item.kind),
              ([kind, rows]) => {
                const key = machine + "/" + kind;
                const keys = rows.map((row) => keyOf(machine, row));
                const count = keys.filter((id) => chosen.has(id)).length;
                const open = expanded.includes(key);
                const label = cleanupLabels[kind];
                const total = cleanupSize(rows);

                const local = rows.filter(
                  (item) => item.kind === "images" && item.origin !== "registry",
                ).length;

                return h.div
                  .key(key)
                  .class("border-t border-line")
                  .children(
                    h.div.class("flex items-center").children(
                      h.label
                        .class("flex min-h-11 flex-1 cursor-pointer items-center gap-2.5 ps-3 py-1")
                        .children(
                          h.input
                            .attr("type", "checkbox")
                            .class("size-4 shrink-0 accent-accent")
                            .checked(count === rows.length)
                            .onMount(partialSelection({ mixed: count > 0 && count < rows.length }))
                            .disabled(busy)
                            .on(
                              "change",
                              Message.Toggle({
                                keys,
                                ...((kind === "volumes" || local > 0) && { reveal: key }),
                              }),
                            ),
                          h.span
                            .class("min-w-0")
                            .children(
                              label,
                              h.span.class("sr-only").children(" on ", name),
                              local > 0 &&
                                h.span
                                  .class("block text-xs text-ink-muted")
                                  .children(String(local) + " may only exist here"),
                            ),
                          h.span
                            .class("text-xs text-ink-muted tabular-nums")
                            .children(
                              count && count < rows.length
                                ? String(count) + "/" + String(rows.length)
                                : String(rows.length),
                            ),
                        ),
                      h.button
                        .class(
                          "flex min-h-11 min-w-11 items-center justify-end gap-2 rounded-md px-3 text-[0.8125rem] text-ink-muted tabular-nums hover:bg-fill",
                        )
                        .attrs({
                          type: "button",
                          "aria-expanded": open ? "true" : "false",
                          "aria-label":
                            label + " on " + name + " details" + (total ? ", " + total : ""),
                        })
                        .on("click", Message.Expand({ key }))
                        .children(total, Icon(h, ChevronDown, open ? "rotate-180" : "")),
                    ),
                    open &&
                      rows.map((item) =>
                        h.label
                          .key(item.id)
                          .class(
                            "flex min-h-12 cursor-pointer items-center gap-3 border-t border-line py-2 ps-6 pe-3 hover:bg-fill",
                          )
                          .children(
                            h.input
                              .attr("type", "checkbox")
                              .class("size-4 shrink-0 accent-accent")
                              .checked(chosen.has(keyOf(machine, item)))
                              .disabled(busy)
                              .on("change", Message.Toggle({ keys: [keyOf(machine, item)] })),
                            ...cleanupRow(h, item),
                          ),
                      ),
                  );
              },
            ),
          ),
      );

      return DialogFrame(h, {
        key: "clean-up",
        open: review !== null,
        onClose: busy ? undefined : Message.Close(),
        closesOnPressOutside: false,
        trigger: (p) =>
          p
            .finalFocus(h.button)
            .class(toolClass(false))
            .attrs({ type: "button", "aria-haspopup": "dialog" })
            .on("click", Message.Open())
            .children(Icon(h, BrushCleaning), h.span.class("max-md:sr-only").children("Clean up")),
        className:
          "ms-auto flex h-dvh w-full max-w-xl flex-col overflow-hidden border-s text-sm short:block short:overflow-y-auto short:overscroll-contain",
        content: (p) => [
          h.div.class("flex items-center gap-2 border-b border-line px-4 py-3 sm:px-5").children(
            p
              .title(
                h.h2
                  .ref(heading)
                  .attrs({ tabindex: "-1", autofocus: "" })
                  .class("me-auto text-lg font-semibold"),
              )
              .children(results ? "Clean-up result" : "Clean up Docker"),
            !results &&
              hosts.length > 0 &&
              Button(h, {
                tone: "quiet",
                disabled: busy || !selected.length,
                onPress: Message.Clear(),
                className: "min-h-11",
              }).children("Clear selection"),
            p
              .close(
                h.button
                  .disabled(busy)
                  .attr("aria-label", "Close")
                  .class(
                    "grid size-11 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-fill",
                  ),
              )
              .children(Icon(h, X)),
          ),
          h.div
            .key(results ? "outcome" : "review")
            .class(
              "min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 sm:p-5 short:overflow-visible",
            )
            .children(
              results
                ? report(h, machines, results, freedSpace(review ?? [], results, sources))
                : [
                    !hosts.length &&
                      !denied.length &&
                      !added.length &&
                      !incomplete.length &&
                      !h.props.sources.some((source) => source.unavailable) &&
                      h.p.children("Nothing to clean up."),
                    ...sections,
                    ...incomplete.map((host) =>
                      h.p
                        .class("wrap-anywhere")
                        .children(
                          "Docker couldn't measure " +
                            host.unmeasured
                              .map((kind) => cleanupLabels[kind].toLowerCase())
                              .join(" or ") +
                            " on " +
                            host.name +
                            ".",
                        ),
                    ),
                    added.length > 0 &&
                      h.p
                        .attr("role", "status")
                        .class("wrap-anywhere")
                        .children(
                          "Reopen Clean up to include " +
                            added.map((host) => host.name).join(", ") +
                            ".",
                        ),
                    ...remote.map(
                      (machine) =>
                        !busy &&
                        EnablePermission(h, {
                          key: "cleanup-" + machine.id,
                          props: { machine, tier: "container-cleanup" },
                        }),
                    ),
                    localOnly.length > 0 &&
                      h.div.class("space-y-2 wrap-anywhere").children(
                        h.h3.class("font-semibold").children("Allow clean-up"),
                        h.p.children(
                          "Run this on " +
                            localOnly.map((host) => host.name).join(", ") +
                            ", then reopen Clean up.",
                        ),
                        h.div.class("flex flex-wrap items-center gap-2").children(
                          h.code.class("select-all").children(permission),
                          CopyButton(h, {
                            key: "permission",
                            props: {
                              text: Redacted.make(permission),
                              label: "Copy command",
                              tone: "secondary",
                              whenCopied: "Copied the command",
                              whenRefused: "Select the command and copy it.",
                            },
                          }),
                        ),
                      ),
                    ...h.props.sources.map(
                      (host) =>
                        host.unavailable &&
                        h.p.class("wrap-anywhere").children(host.name + " · " + host.unavailable),
                    ),
                  ],
            ),
          h.div.class("space-y-3 border-t border-line bg-surface p-4 sm:px-5").children(
            !results &&
              hosts.length > 0 &&
              h.div
                .attr("role", "status")
                .class("space-y-1")
                .children(
                  h.p
                    .class(
                      "flex flex-wrap items-baseline justify-between gap-x-3 font-semibold tabular-nums",
                    )
                    .children(
                      busy
                        ? processed.toLocaleString() +
                            " of " +
                            selected.length.toLocaleString() +
                            " processed"
                        : selected.length.toLocaleString() + " selected",
                      size && h.span.children(size),
                    ),
                  selected.length > 0 &&
                    h.p
                      .class(volumes.length ? "font-medium text-danger" : "text-ink-muted")
                      .children(
                        volumes.length
                          ? (containers
                              ? "Permanently erases container files and all data in "
                              : "Permanently erases all data in ") +
                              plural(volumes.length, "volume") +
                              "."
                          : containers
                            ? "Deletion is permanent, including files inside containers."
                            : "Deletion is permanent.",
                      ),
                ),
            h.div.class("flex flex-wrap justify-end gap-2").children(
              Button(h, {
                disabled: busy,
                onPress: Message.Close(),
                className: "min-h-11",
              }).children(results || !hosts.length ? "Done" : "Cancel"),
              !results &&
                hosts.length > 0 &&
                Button(h, {
                  tone: "danger",
                  disabled: busy || !selected.length,
                  onPress: Message.Submit(),
                  className: "min-h-11",
                }).children(
                  busy
                    ? "Deleting…"
                    : selected.length
                      ? "Delete " + plural(selected.length, "item")
                      : "Delete",
                ),
            ),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide([Clean.layer]));
