import { Effect, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button as KitButton } from "effect/ui/kit";
import { CircleCheck, RefreshCw, TriangleAlert } from "lucide";

import { Hub } from "#/rpc/Hub.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { externalLink, guideLink, releaseNotes } from "#/ui/guideLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { menuItemClass } from "#/ui/Menu.ts";

const Message = UiSchema.TaggedEnum({
  Pressed: {},
  Checked: { newerVersion: Schema.NullOr(Schema.String) },
  Failed: {},
});

const keepFocus = Mount.make("KeepFocus", {}, (link: HTMLElement) =>
  Effect.sync(() => {
    if (document.activeElement?.contains(link)) {
      link.focus();
    }

    return Component.noop;
  }),
);

class CheckForUpdates extends Command.Service<CheckForUpdates>()("web/CheckForUpdates", {
  args: {},
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => () =>
        hub
          .request((client) => client.CheckForUpdates())
          .pipe(Effect.match({ onFailure: () => Message.Failed(), onSuccess: Message.Checked })),
    ),
  );
}

const states = {
  Idle: { icon: RefreshCw, label: "Check for updates" },
  Checking: { icon: null, label: "Checking…" },
  UpToDate: { icon: CircleCheck, label: "You're up to date" },
  Failed: { icon: TriangleAlert, label: "Couldn't check. Try again" },
} as const;

export const UpdateCheck = Html.component({
  name: "UpdateCheck",
  props: Schema.Struct({
    newerVersion: Schema.NullOr(Schema.String),
    place: Schema.Literals(["Menu", "Page"]),
  }),
  model: Schema.Struct({
    state: Schema.Literals(["Idle", "Checking", "UpToDate", "Failed"]),
    found: Schema.NullOr(Schema.String),
  }),
  message: Message,
})
  .make({
    init: () => ({ state: "Idle", found: null }),
    update: {
      Pressed: ($) => $.evolve({ state: "Checking" }).run(CheckForUpdates.make({})),
      Checked: ($, { newerVersion }) =>
        newerVersion === null
          ? $.evolve({ state: "UpToDate" })
          : $.evolve({ state: "Idle", found: newerVersion }),
      Failed: ($) => $.evolve({ state: "Failed" }),
    },
    view: (h, { state, found }) => {
      const { place } = h.props;
      const { icon, label } = states[state];
      const newerVersion = state === "Checking" ? null : (h.props.newerVersion ?? found);
      const status = h.p.attr("role", "status").class("sr-only");

      if (newerVersion !== null) {
        const available = `FleetFrog ${newerVersion} is available`;
        const whatsNew = externalLink(h, "What's new", releaseNotes(newerVersion));

        return h.div.children(
          status.children(found === null ? "" : available),
          h.div
            .class("text-sm", place === "Menu" && "px-3 py-2")
            .children(
              h.p.class("font-medium").children(available),
              h.div
                .class("mt-1 flex flex-wrap gap-x-4 gap-y-1")
                .children(
                  found === null ? whatsNew : whatsNew.onMount(keepFocus()),
                  guideLink(h, "How to update", "install.md#update"),
                ),
            ),
        );
      }

      const disabled = state === "Checking";
      const onPress = Message.Pressed();

      return h.div.children(
        status.children(state === "Idle" ? "" : label),
        (place === "Menu"
          ? KitButton(h, { props: { disabled, focusableWhenDisabled: true }, onPress }).class(
              menuItemClass,
            )
          : Button(h, { size: "compact", disabled, focusableWhenDisabled: true, onPress })
        ).children(icon === null ? Spinner(h, "mx-0.5") : Icon(h, icon, "text-ink-muted"), label),
      );
    },
  })
  .pipe(Component.provide(CheckForUpdates.layer));
