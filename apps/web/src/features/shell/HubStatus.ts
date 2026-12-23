import { Effect, Schema, Stream } from "effect";
import { Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { HubState } from "#/rpc/Hub.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

const Message = UiSchema.TaggedEnum({
  ChangedAnnouncement: { active: Schema.Boolean },
});

const labels = {
  Connecting: ["Connecting…", "bg-ink-muted"],
  Live: ["Connected", "bg-clean"],
  Restarting: ["Waiting for the hub to restart", "bg-changes"],
  Reconnecting: ["Hub unreachable, retrying", "bg-danger"],
  Outdated: ["Out of date", "bg-changes"],
} as const;

export const HubStatus = Html.component({
  name: "HubStatus",
  props: Schema.Struct({
    status: HubState.fields.status,
    stale: Schema.NullOr(Schema.DateTimeUtc),
  }),
  model: Schema.Boolean,
  message: Message,
}).make({
  init: () => false,
  update: {
    ChangedAnnouncement: (_, { active }) => active,
  },
  subscriptions: ({ props }) => [
    props.stale !== null &&
      Subscription.make(
        "announce",
        Stream.make(
          { active: false, delay: 0 },
          { active: true, delay: 5000 },
          { active: false, delay: 6000 },
        ).pipe(
          Stream.mapEffect(({ active, delay }) =>
            Effect.succeed(Message.ChangedAnnouncement({ active })).pipe(Effect.delay(delay)),
          ),
        ),
      ),
  ],
  view: (h, model) => {
    const { status, stale } = h.props;
    const [label, tone] = labels[status];

    return h.div.class("relative").children(
      h.p
        .attrs({
          role: "status",
          tabindex: stale ? "0" : undefined,
          "aria-describedby": stale ? "hub-details" : undefined,
        })
        .class("peer rounded-md text-sm text-ink-muted")
        .children(
          h.span
            .key(status)
            .class("flex items-center gap-2 " + (status === "Connecting" ? "appears-late" : ""))
            .children(
              h.span.attr("aria-hidden", "true").class("size-2 rounded-full " + tone),
              label,
            ),
        ),
      stale &&
        h.div
          .attr("id", "hub-details")
          .class(
            "pointer-events-none absolute start-0 z-[5] mt-2.5 w-64 max-w-[85vw] rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-xl transition-[opacity,visibility] duration-150 peer-hover:visible peer-hover:opacity-100 peer-focus:visible peer-focus:opacity-100 " +
              (model ? "visible opacity-100" : "invisible opacity-0"),
          )
          .children(
            h.span
              .attr("aria-hidden", "true")
              .class(
                "absolute -top-[5px] start-[11px] size-2 rotate-45 border-s border-t border-line bg-surface",
              ),
            status === "Restarting"
              ? "The hub was stopped. This page will reconnect by itself when it starts again. Last updated "
              : "This page may be out of date. Last updated ",
            RelativeTime(h, { props: { at: stale } }),
            ".",
          ),
    );
  },
});
