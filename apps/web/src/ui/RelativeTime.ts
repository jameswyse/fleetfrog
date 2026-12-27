import { Clock, DateTime, Schedule, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Query, Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { dateAndTime } from "./dateFormats.ts";
import { formatAge, speakAge, formatRelative } from "./formatRelativeTime.ts";
import { showExactTime } from "./showExactTime.ts";

export class Now extends Query.StreamService<Now>()("web/Now", {
  args: {},
  success: Schema.Int,
}) {
  static readonly layer = this.toLayer(() =>
    Stream.fromEffect(Clock.currentTimeMillis).pipe(Stream.repeat(Schedule.spaced("15 seconds"))),
  );
}

export const RelativeTime = Html.component({
  name: "RelativeTime",
  props: Schema.Struct({
    at: Schema.DateTimeUtc,
    format: Schema.optionalKey(Schema.Literals(["age", "phrase"])),
  }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { now: { query: Now, args: () => ({}) } },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const { at, format } = h.props;
      const date = DateTime.toDate(at);

      const time = h.time
        .onMount(showExactTime())
        .class(
          "pointer-coarse:relative pointer-coarse:z-1 pointer-coarse:underline decoration-dotted decoration-ink-muted/60 underline-offset-3",
        )
        .attrs({ datetime: date.toISOString(), title: dateAndTime.format(date) });

      const now = AsyncResult.getOrElse(h.queries.now, () => Date.now());

      return format === "age"
        ? time.children(
            h.span.attr("aria-hidden", "true").children(formatAge(at, now)),
            h.span.class("sr-only").children(speakAge(at, now)),
          )
        : time.children(formatRelative(at, now));
    },
  })
  .pipe(Component.provide(Now.layer));
