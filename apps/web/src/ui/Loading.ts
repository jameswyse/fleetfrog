import { Effect, Schema, Stream } from "effect";
import { Command, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Reload, ReloadUnlessEditing } from "#/app/reload.ts";

import { Button, Spinner } from "./Button.ts";

type LoadingPlace = "page" | "settings" | "pane";

export const LoadingReason = Schema.Literals(["Page", "Hub", "Repositories"]);
export type LoadingReason = typeof LoadingReason.Type;

const explanations = {
  Page: "Still downloading this page.",
  Hub: "Still waiting for the hub.",
  Repositories: "Still waiting for your repos.",
};

const Message = UiSchema.TaggedEnum({
  Waited: {},
  RequestedReload: {},
  CheckedForChanges: { reloaded: Schema.Boolean },
});

const explainWait = Subscription.make(
  "explainWait",
  Stream.fromEffect(Effect.as(Effect.sleep("10 seconds"), Message.Waited())),
);

const LoadingDetail = Html.component({
  name: "LoadingDetail",
  props: Schema.Struct({ reason: LoadingReason }),
  model: Schema.Literals(["Waiting", "Slow", "MayLoseChanges"]),
  restore: false,
  message: Message,
}).make({
  init: () => "Waiting" as const,
  subscriptions: ({ model }) => [model === "Waiting" && explainWait],
  update: {
    Waited: () => "Slow" as const,
    RequestedReload: ($) =>
      $.run(
        $.model === "MayLoseChanges"
          ? Reload.make({}).pipe(Command.asNoop)
          : Command.map(ReloadUnlessEditing.make({}), (reloaded) =>
              Message.CheckedForChanges({ reloaded }),
            ),
      ),
    CheckedForChanges: ($, { reloaded }) => (reloaded ? $.model : ("MayLoseChanges" as const)),
  },
  view: (h, wait) =>
    h.div
      .class(wait !== "Waiting" ? "loading-detail" : "visible sr-only")
      .children(
        h.span
          .attr("role", "status")
          .children(
            wait === "MayLoseChanges"
              ? "Reloading may lose changes on this page."
              : wait === "Slow" && explanations[h.props.reason],
          ),
        wait !== "Waiting" &&
          Button(h, { size: "compact", onPress: Message.RequestedReload() }).children(
            wait === "Slow" ? "Reload" : "Reload anyway",
          ),
      ),
});

function loadingMark<M>(
  h: Html.H<M>,
  place: LoadingPlace,
  reason: LoadingReason,
  className: string,
) {
  return h.div
    .key("loading")
    .attr("data-loading", place)
    .class(className)
    .children(LoadingDetail(h, { key: reason, props: { reason } }));
}

export const pageLoadingMark = <M>(h: Html.H<M>, reason: LoadingReason) =>
  loadingMark(h, "page", reason, "");

export const settingsLoadingMark = <M>(h: Html.H<M>, reason: LoadingReason) =>
  loadingMark(h, "settings", reason, "min-h-32");

export const paneLoadingMark = <M>(
  h: Html.H<M>,
  reason: LoadingReason,
  className = "min-h-[50dvh]",
) => loadingMark(h, "pane", reason, className);

export function PanelLoading<M>(h: Html.H<M>, label: string, className = "py-10") {
  return h.div
    .key("loading")
    .attr("role", "status")
    .children(
      h.div
        .class(
          "appears-late flex flex-col items-center justify-center gap-2.5 text-center text-sm text-ink-muted " +
            className,
        )
        .children(Spinner(h, "", "size-5"), label),
    );
}

export function LineLoading<M>(h: Html.H<M>, label: string) {
  return h.span
    .key("loading")
    .class("appears-late flex items-center gap-2")
    .children(Spinner(h), label);
}
