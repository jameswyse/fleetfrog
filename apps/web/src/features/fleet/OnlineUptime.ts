import { DateTime, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { formatDuration } from "#/ui/formatDuration.ts";
import { Now } from "#/ui/RelativeTime.ts";

export const OnlineUptime = Html.component({
  name: "OnlineUptime",
  props: Schema.Struct({ bootedAt: Schema.DateTimeUtc }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { now: { query: Now, args: () => ({}) } },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) =>
      h.span.children(
        AsyncResult.isSuccess(h.queries.now)
          ? formatDuration(h.queries.now.value - DateTime.toEpochMillis(h.props.bootedAt))
          : "",
      ),
  })
  .pipe(Component.provide(Now.layer));
