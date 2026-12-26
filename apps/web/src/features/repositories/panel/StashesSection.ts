import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { canRun } from "#/rpc/viewerRole.ts";
import { Button } from "#/ui/Button.ts";
import { plural } from "#/ui/plural.ts";
import { Stash } from "@fleetfrog/protocol/domain/checkout";
import { machineLabel, Machine } from "@fleetfrog/protocol/domain/fleet";

import { machineBlocker } from "../../actions/actionAvailability.ts";
import { CheckoutActionProps } from "../../actions/ActionForm.ts";
import { confirmation } from "../../actions/confirmation.ts";
import { activeRunFor } from "../../actions/runLookup.ts";
import { ListSection, shortListInCard } from "./ListSection.ts";
import { panelQueries, runsOf } from "./panelQueries.ts";
import { ShortList } from "./ShortList.ts";

const KnownStash = Schema.Struct({ ...Stash.fields, sha: Schema.String });
type KnownStash = typeof KnownStash.Type;

function isKnown(stash: Stash): stash is KnownStash {
  return stash.sha !== null;
}

const Stashes = Schema.NonEmptyArray(KnownStash);

export const DropStashesDialog = confirmation(
  "DropStashesDialog",
  Schema.Struct({
    machine: Machine,
    path: Schema.String,
    stashes: Stashes,
    blocked: Schema.NullOr(Schema.String),
  }),
  (h, { machine, path, stashes, blocked }) => {
    const [only] = stashes;

    const title =
      stashes.length === 1
        ? `Drop “${only.message}”?`
        : `Drop ${plural(stashes.length, "stash", "stashes")}?`;

    if (blocked !== null) {
      return { title, body: [h.p.class("wrap-anywhere").children(blocked, ".")], action: null };
    }

    return {
      title,
      tone: "danger",
      body: [
        stashes.length === 1 && h.p.class("break-words text-ink-muted").children(only.message),
        h.p.children(
          stashes.length === 1 ? "It leaves" : "They leave",
          " the stash list on",
          " ",
          machineLabel(machine),
          " and ",
          stashes.length === 1 ? "goes" : "go",
          " to the Trash, where you can restore ",
          stashes.length === 1 ? "it" : "them",
          " until you empty it. Stashes made meanwhile are left alone.",
        ),
      ],
      action: {
        label: `Drop ${plural(stashes.length, "stash", "stashes")}`,
        request: {
          _tag: "Targeted",
          runs: [
            {
              machineId: machine.id,
              request: {
                _tag: "DropStashes",
                path,
                stashes: [
                  { index: only.index, sha: only.sha },
                  ...stashes.slice(1).map(({ index, sha }) => ({ index, sha })),
                ],
              },
            },
          ],
        },
      },
    };
  },
);

const Message = UiSchema.TaggedEnum({ RequestedDrop: { stashes: Stashes }, Closed: {} });

export const StashesSection = Html.component({
  name: "StashesSection",
  props: CheckoutActionProps,
  model: Schema.NullOr(Stashes),
  message: Message,
  queries: panelQueries,
}).make({
  init: () => null,
  update: { RequestedDrop: (_$, { stashes }) => stashes, Closed: () => null },
  view: (h, dropping) => {
    const { machine, checkout, git } = h.props;
    const mayDrop = !checkout.unavailable && canRun(h.queries.session, "DropStashes");
    const runs = runsOf(h.queries.runs);
    const setDropping = (stashes: typeof Stashes.Type) => Message.RequestedDrop({ stashes });

    const blocked = machineBlocker(machine, "DropStashes");

    const busy = activeRunFor(runs, { machineId: machine.id, checkout }) !== undefined;
    const known = git.stashes.items.filter(isKnown);
    const [first, ...rest] = known;

    return ListSection(h, {
      title: "Stashes",
      count: git.stashes.total,
      children: [
        ShortList(h, {
          items: git.stashes.items,
          total: git.stashes.total,
          noun: "stash",
          pluralNoun: "stashes",
          ...shortListInCard,
          render: (stash) =>
            h.li
              .key(String(stash.index))
              .class(
                "flex min-h-8 items-start gap-2 rounded-lg px-2 py-1.5 text-sm max-xs:flex-wrap hover:bg-fill",
              )
              .children(
                h.span
                  .class("mt-0.5 shrink-0 rounded bg-chip px-1.5 font-mono text-xs text-ink-muted")
                  .children(String(stash.index)),
                h.span.class("min-w-0 flex-1 break-words max-xs:basis-2/3").children(stash.message),
                isKnown(stash) &&
                  mayDrop &&
                  blocked === null &&
                  h.button
                    .attr("type", "button")
                    .disabled(busy)
                    .on("click", setDropping([stash]))
                    .attr("aria-label", `Drop stash ${stash.index}, ${stash.message}`)
                    .class(
                      "shrink-0 rounded px-1.5 py-0.5 text-xs text-ink-muted hover:bg-surface hover:text-danger disabled:cursor-not-allowed disabled:opacity-60",
                    )
                    .children("Drop"),
              ),
          key: "stashes",
        }),
        first !== undefined &&
          rest.length > 0 &&
          mayDrop &&
          blocked === null &&
          h.div
            .class("border-t border-line px-2 pt-2 pb-1.5")
            .children(
              Button(h, { disabled: busy, onPress: setDropping([first, ...rest]) }).children(
                known.length === git.stashes.total
                  ? "Drop all stashes…"
                  : `Drop the ${known.length} listed stashes…`,
              ),
            ),
        mayDrop &&
          blocked !== null &&
          h.p.class("px-2 py-1.5 text-xs text-ink-muted").children(blocked, "."),
        mayDrop &&
          dropping !== null &&
          DropStashesDialog(h, {
            key: "drop",
            props: { machine, path: checkout.path, stashes: dropping, blocked },
            onEmit: { Closed: () => Message.Closed(), Started: () => Message.Closed() },
          }),
      ],
    });
  },
});
