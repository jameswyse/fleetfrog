import { Effect, Schema, Stream } from "effect";
import { Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CloudOff, RefreshCw } from "lucide";

import { HubState } from "#/rpc/Hub.ts";
import { Spinner } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

const Message = UiSchema.TaggedEnum({
  ChangedAnnouncement: { active: Schema.Boolean },
});

const statuses = {
  Connecting: { label: "Connecting…", tone: "text-ink-muted", icon: null, details: null },
  Live: { label: "Connected", tone: "text-clean", icon: null, details: null },
  Restarting: {
    label: "Waiting for the hub to restart",
    tone: "text-changes",
    icon: CloudOff,
    details: "The hub was stopped. This page will reconnect by itself when it starts again.",
  },
  Reconnecting: {
    label: "Hub unreachable, retrying",
    tone: "text-danger",
    icon: CloudOff,
    details: "This page may be out of date.",
  },
  Outdated: {
    label: "Out of date",
    tone: "text-changes",
    icon: RefreshCw,
    details: "FleetFrog was updated. Reload the page to keep using it.",
  },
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
    const { label, tone, icon, details } = statuses[status];

    return h.div.class("relative min-w-0").children(
      h.p
        .attrs({
          role: "status",
          tabindex: details ? "0" : undefined,
          "aria-describedby": details ? "hub-details" : undefined,
        })
        .class(
          "peer rounded-md text-sm text-ink-muted pointer-coarse:-mx-2 pointer-coarse:-my-3 pointer-coarse:px-2 pointer-coarse:py-3",
        )
        .children(
          h.span
            .key(status)
            .class("flex items-center gap-2 " + (status === "Connecting" ? "appears-late" : ""))
            .children(
              h.span
                .attr("aria-hidden", "true")
                .class("size-2 shrink-0 rounded-full bg-current max-lg:hidden " + tone),
              status === "Connecting" && Spinner(h, "lg:hidden", "size-4"),
              icon && Icon(h, icon, "size-5 lg:hidden " + tone),
              h.span.class("max-lg:sr-only lg:truncate").children(label),
            ),
        ),
      details &&
        h.div
          .attr("id", "hub-details")
          .class(
            "pointer-events-none absolute -end-12 z-[5] mt-2.5 w-52 sm:w-64 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-xl transition-[opacity,visibility] duration-150 peer-hover:visible peer-hover:opacity-100 peer-focus:visible peer-focus:opacity-100 " +
              (model ? "visible opacity-100" : "invisible opacity-0"),
          )
          .children(
            h.span
              .attr("aria-hidden", "true")
              .class(
                "absolute -top-[5px] end-[54px] size-2 rotate-45 border-s border-t border-line bg-surface",
              ),
            `${label}. ${details}`,
            stale && [" Last updated ", RelativeTime(h, { props: { at: stale } }), "."],
          ),
    );
  },
});
