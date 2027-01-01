import { DateTime, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { formatDuration, wholeDays } from "#/ui/formatDuration.ts";
import { Now } from "#/ui/RelativeTime.ts";

export const OnlineUptime = Html.component({
  name: "OnlineUptime",
  props: Schema.Struct({
    bootedAt: Schema.DateTimeUtc,
    onlyDays: Schema.optionalKey(Schema.Literal(true)),
  }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { now: { query: Now, args: () => ({}) } },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const now = AsyncResult.getOrElse(h.queries.now, () => Date.now());

      const uptime = now - DateTime.toEpochMillis(h.props.bootedAt);
      const full = formatDuration(uptime);

      return h.props.onlyDays
        ? h.span.attr("title", full).children(formatDuration(wholeDays(uptime)))
        : h.span.children(full);
    },
  })
  .pipe(Component.provide(Now.layer));
