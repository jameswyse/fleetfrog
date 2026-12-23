import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Check, Link } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { copyText } from "#/ui/copyText.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";

const Outcome = UiSchema.TaggedEnum({
  Idle: {},
  Copied: { name: Schema.String },
  Refused: { address: Schema.String },
});

const Message = UiSchema.TaggedEnum({
  Toggled: { open: Schema.Boolean },
  Chose: { name: Schema.String, href: Schema.String },
  Finished: { outcome: Outcome },
});

const copyAddress = Command.make(
  "Library/copyAddress",
  { args: { name: Schema.String, href: Schema.String } },
  Effect.fnUntraced(function* ({ name, href }) {
    const address = new URL(href, globalThis.location.origin).href;

    return Message.Finished({
      outcome: (yield* copyText(address)) ? Outcome.Copied({ name }) : Outcome.Refused({ address }),
    });
  }),
);

export const CopyLink = Html.component({
  name: "CopyLink",
  props: Schema.Struct({
    item: Schema.String,
    version: Schema.NullOr(Schema.Int),
    file: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ open: Schema.Boolean, outcome: Outcome }),
  message: Message,
}).make({
  init: () => ({ open: false, outcome: Outcome.Idle() }),
  update: {
    Toggled: ($, { open }) => $.evolve({ open, outcome: Outcome.Idle() }),
    Chose: ($, { name, href }) => $.run(copyAddress.make({ name, href })),
    Finished: ($, { outcome }) => $.evolve({ outcome }),
  },
  view: (h, { open, outcome }) => {
    const { item, version, file } = h.props;

    const choice = (name: string, href: string) =>
      MenuItem(
        h,
        outcome._tag === "Copied" && outcome.name === name ? Check : Link,
        name,
        Message.Chose({ name, href }),
      );

    return h.div.children(
      Menu(h, {
        key: "copy",
        label: "Copy link",
        open,
        onOpenChange: (next) => Message.Toggled({ open: next }),
        triggerClass:
          "inline-flex min-h-9 items-center gap-2 rounded-md border border-line bg-surface px-3 text-sm font-medium whitespace-nowrap hover:bg-surface-raised",
        trigger: [Icon(h, Link), h.span.class("max-sm:sr-only").children("Copy link")],
        content: [
          choice("Link to the latest version", AppRoute.LibraryItem.href({ params: { item } })),
          version !== null &&
            choice(
              `Link to version ${version}`,
              AppRoute.LibraryVersion.href({
                params: { item, version },
                search: file === null ? {} : { file },
              }),
            ),
          h.p
            .key("copied")
            .attr("role", "status")
            .class("px-3 pt-1 pb-2 text-[0.8125rem] text-ink-muted")
            .children(
              outcome._tag === "Copied"
                ? "Link copied."
                : outcome._tag === "Refused"
                  ? "Your browser blocked copying. Copy the link here:"
                  : "The latest link always opens the newest version.",
            ),
          outcome._tag === "Refused" &&
            h.div
              .key("address")
              .class("px-3 pb-2")
              .children(
                h.input
                  .attrs({ type: "text", readonly: "", "aria-label": "Link", dir: "ltr" })
                  .value(outcome.address)
                  .class(
                    "min-h-9 w-full rounded-md border border-line bg-canvas px-2 font-mono text-base sm:text-xs",
                  ),
              ),
        ],
      }),
    );
  },
});
