import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { plural } from "#/ui/plural.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { titleHeading, unclippedBody } from "#/ui/sectionBand.ts";
import { UsageMeasure } from "@fleetfrog/protocol/domain/preferences";
import { totalTokens } from "@fleetfrog/protocol/domain/usage";

import { phoneWidth } from "../overview/phoneDetails.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { ReadUsage } from "./readUsage.ts";
import { recentUsage } from "./recentCosts.ts";
import { countingText, refreshFailureText } from "./usageLabels.ts";
import { UsagePanel } from "./UsagePanel.ts";
import {
  assignColors,
  chartedColors,
  SeriesColors,
  shownMeasure,
  UsagePeriod,
} from "./usageView.ts";

const SummarizedRoute = AppRoute.subset(["Project", "Machine"]);
type SummarizedRoute = typeof SummarizedRoute.Type;

const Message = UiSchema.TaggedEnum({
  Resized: { phone: Schema.Boolean },
  Measured: { measure: UsageMeasure },
  FinishedSave: { state: SaveState },
  Received: { period: UsagePeriod },
});

function subjectOf(route: SummarizedRoute) {
  return route._tag === "Project"
    ? { project: route.params.projectId }
    : { machine: route.params.machineId };
}

export const UsageSummary = Html.component({
  name: "UsageSummary",
  props: Schema.Struct({
    owner: Schema.String,
    route: SummarizedRoute,
  }),
  model: Schema.Struct({ phone: Schema.Boolean, colors: SeriesColors }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    usage: {
      query: ReadUsage,
      args: ({ props: { owner, route }, model: { phone } }) =>
        recentUsage(owner, phone && route._tag === "Machine" ? "day" : "model", subjectOf(route)),
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? Message.Received({ period: result.value }) : undefined,
    },
  },
})
  .make({
    init: () => ({ phone: false, colors: {} }),
    subscriptions: () => [
      HtmlSubscription.onMediaQuery(phoneWidth, (phone) => Message.Resized({ phone })),
    ],
    update: {
      Resized: ($, { phone }) => $.evolve({ phone }),
      Measured: ($, { measure }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { measure }).pipe(Command.asNoop),
          Command.map(SavePreference.make({ patch: { usage: { measure } } }), (state) =>
            Message.FinishedSave({ state }),
          ),
        ),
      FinishedSave: ($, { state }) => $.send(ToastProvider, viewSaveNotice("usage", state)),
      Received: ($, { period }) =>
        $.evolve({
          colors: assignColors(
            $.model.colors,
            period,
            shownMeasure(period, $.props.route.search.measure),
          ),
        }),
    },
    view: (h, { colors, phone }) => {
      const { route } = h.props;
      const { measure: chosen } = route.search;
      const { usage } = h.queries;

      if (AsyncResult.isInitial(usage)) {
        return h.div.attr("aria-busy", "true").class("peer/usage hidden");
      }

      const loaded = loadedValue(usage);
      const period = loaded !== null && totalTokens(loaded.total) > 0 ? loaded : null;

      const status = AsyncResult.isFailure(usage)
        ? refreshFailureText
        : period === null && loaded !== null && loaded.uncounted > 0
          ? countingText(loaded.uncounted)
          : null;

      const unused = period === null && status === null;

      if (unused && route._tag === "Machine") {
        return h.text("");
      }

      const measure = period && shownMeasure(period, chosen);

      return h.section.class("text-sm [&>section]:rounded-t-none").children(
        h.div.class(`${titleHeading} flex-wrap`).children(
          h.h3.class("text-base font-semibold").children("Usage"),
          period &&
            h.span
              .class("text-[0.8125rem] text-ink-muted tabular-nums")
              .children(plural(period.total.sessions, "session")),
          forwardLink(
            h,
            AppRoute.Usage.href({
              search: {
                ...subjectOf(route),
                by: "model",
                ...(chosen !== undefined && { measure: chosen }),
              },
            }),
            "Open Usage",
          ),
        ),
        period &&
          measure &&
          UsagePanel(h, {
            props: {
              simple: phone && route._tag === "Machine",
              period,
              measure,
              names: { snapshot: null, fleet: null },
              colors: chartedColors(colors, period, measure),
            },
            onEmit: (event) => event,
          }),
        unused
          ? h.p
              .class(`${unclippedBody} px-4 py-3 text-ink-muted`)
              .children("No usage in the last 30 days.")
          : h.p
              .attr("role", "status")
              .class(
                "text-ink-muted empty:sr-only",
                period === null ? `${unclippedBody} px-4 py-3` : "mt-2",
              )
              .children(status),
      );
    },
  })
  .pipe(Component.provide([ReadUsage.layer, SavePreference.layer]));
