import { DateTime, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { externalLink } from "#/ui/guideLink.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

import { ShortList } from "../repositories/panel/ShortList.ts";
import { LiveBoat } from "../settings/boat/liveBoat.ts";
import { money } from "../usage/usageLabels.ts";

const sandboxesOnBoat = "https://boat.dev/dashboard?tab=sandboxes";
const month = new Intl.DateTimeFormat(undefined, { month: "long", timeZone: "UTC" });

export const CloudSandboxes = Html.component({
  name: "CloudSandboxes",
  props: Schema.Struct({}),
  model: Schema.Null,
  message: Schema.Never,
  queries: { boat: { query: LiveBoat, args: () => ({}) } },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const { boat } = h.queries;
      const status = AsyncResult.isSuccess(boat) && boat.value._tag === "Ready" && boat.value.value;

      const section = h.section
        .attr("aria-labelledby", "cloud-sandboxes")
        .class("space-y-1.5 empty:hidden");

      if (!status || (status.reading === null && status.failure === null)) {
        return section;
      }

      const { reading, failure } = status;
      const awake = reading?.awake ?? [];
      const count = awake.length === 0 ? "None awake" : `${awake.length} awake`;

      return section.children(
        h.div
          .class("flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 text-sm text-ink-muted")
          .children(
            h.h2
              .attr("id", "cloud-sandboxes")
              .class("text-base font-semibold text-ink")
              .children("Cloud sandboxes"),
            h.p.children(
              reading === null
                ? "The hub couldn't read them from Boat."
                : failure === null
                  ? count
                  : [
                      `${count} when last read `,
                      RelativeTime(h, { key: "read", props: { at: reading.readAt } }),
                    ],
            ),
            reading !== null &&
              h.p
                .class("tabular-nums")
                .children(
                  `${money(reading.dollarsThisMonth)} of machine time in ${month.format(DateTime.toDate(reading.monthStart))}, at list price`,
                ),
            h.div
              .class("sm:ms-auto")
              .children(
                failure === null
                  ? externalLink(h, "Open Boat", sandboxesOnBoat)
                  : h.a
                      .attr("href", AppRoute.BoatSettings.href())
                      .class("font-medium text-accent-text hover:underline")
                      .children("Check the connection"),
              ),
          ),
        awake.length > 0 &&
          h.div.class("overflow-hidden rounded-xl border border-line bg-surface").children(
            ShortList(h, {
              key: "awake",
              items: awake,
              total: awake.length,
              noun: "sandboxes",
              listClassName: "divide-y divide-line",
              footerClassName: "mb-3 px-4",
              movesFocus: true,
              render: ({ id, name, awakeSince, dollarsThisMonth }) =>
                h.li
                  .key(id)
                  .class("flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-3 text-sm")
                  .children(
                    h.span
                      .class("w-full min-w-0 font-medium wrap-anywhere sm:w-auto sm:flex-1")
                      .children(name),
                    h.span
                      .class("flex-1 text-ink-muted sm:flex-none")
                      .children(
                        "Started ",
                        RelativeTime(h, { key: id, props: { at: awakeSince } }),
                      ),
                    h.span
                      .class("min-w-16 text-end font-medium tabular-nums")
                      .children(money(dollarsThisMonth)),
                  ),
            }),
          ),
      );
    },
  })
  .pipe(Component.provide(LiveBoat.layer));
