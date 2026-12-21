import { Clock, DateTime, Schedule, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Query, Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { formatAge, speakAge, formatRelative } from "./formatRelativeTime.ts";

const absolute = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
export class Now extends Query.StreamService<Now>()("web/Now", {
  args: {},
  success: Schema.Number,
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
      const time = h.time.attrs({ datetime: date.toISOString(), title: absolute.format(date) });

      if (!AsyncResult.isSuccess(h.queries.now)) {
        return time;
      }

      const now = h.queries.now.value;

      return format === "age"
        ? time.children(
            h.span.attr("aria-hidden", "true").children(formatAge(at, now)),
            h.span.class("sr-only").children(speakAge(at, now)),
          )
        : time.children(formatRelative(at, now));
    },
  })
  .pipe(Component.provide(Now.layer));
