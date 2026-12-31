import { Clock, DateTime, Schedule, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Query, Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { dateAndTime } from "./dateFormats.ts";
import { formatAge, speakAge, formatRelative } from "./formatRelativeTime.ts";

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
    format: Schema.optionalKey(Schema.Literals(["age", "phrase", "short"])),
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
      const time = h.time.attrs({ datetime: date.toISOString(), title: dateAndTime.format(date) });

      const now = AsyncResult.getOrElse(h.queries.now, () => Date.now());

      const age = formatAge(at, now);

      return format === "age" || format === "short"
        ? time.children(
            h.span
              .attr("aria-hidden", "true")
              .children(format === "short" && age !== "now" ? age + " ago" : age),
            h.span.class("sr-only").children(speakAge(at, now)),
          )
        : time.children(formatRelative(at, now));
    },
  })
  .pipe(Component.provide(Now.layer));
