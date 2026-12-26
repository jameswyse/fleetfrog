import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { isOutdated, loadedValue } from "#/rpc/keepLoaded.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { plural } from "#/ui/plural.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { UsageMeasure } from "@fleetfrog/protocol/domain/preferences";
import { totalTokens } from "@fleetfrog/protocol/domain/usage";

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
    titleClass: Schema.String,
  }),
  model: Schema.Struct({ colors: SeriesColors }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    usage: {
      query: ReadUsage,
      args: ({ props: { owner, route } }) => recentUsage(owner, "model", subjectOf(route)),
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? Message.Received({ period: result.value }) : undefined,
    },
  },
})
  .make({
    init: () => ({ colors: {} }),
    update: {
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
    view: (h, { colors }) => {
      const { route, titleClass } = h.props;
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

      return h.section.class("space-y-2 text-sm").children(
        h.div.class("flex min-h-9 items-center gap-x-2.5 max-xs:flex-wrap").children(
          h.h3.class(titleClass).children("Usage"),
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
              owner: h.props.owner,
              period,
              measure,
              names: { snapshot: null, fleet: null },
              colors: chartedColors(colors, period, measure),
              outdated: isOutdated([usage]),
            },
            onEmit: (event) => event,
          }),
        unused
          ? h.p
              .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
              .children("No usage in the last 30 days.")
          : h.p
              .attr("role", "status")
              .class(period === null ? "text-ink-muted" : "sr-only")
              .children(status),
      );
    },
  })
  .pipe(Component.provide([ReadUsage.layer, SavePreference.layer]));
