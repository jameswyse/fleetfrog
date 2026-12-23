import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { fleetQuery, currentFleet } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { totalTokens } from "@fleetfrog/protocol/domain/usage";

import { ReadUsage } from "../../usage/readUsage.ts";
import { recentUsage } from "../../usage/recentCosts.ts";
import { TopSessions } from "../../usage/TopSessions.ts";
import { UsageSummary } from "../../usage/UsageSummary.ts";
import { shownMeasure } from "../../usage/usageView.ts";
import { Snapshot } from "../directoryModel.ts";

export const ProjectUsage = Html.component({
  name: "ProjectUsage",
  props: Schema.Struct({
    owner: Schema.String,
    route: AppRoute.subset(["Project"]),
    snapshot: Snapshot,
  }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    fleet: fleetQuery,
    usage: {
      query: ReadUsage,
      args: ({ props: { owner, route } }) =>
        recentUsage(owner, "model", { project: route.params.projectId }),
    },
  },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const { owner, route, snapshot } = h.props;
      const { usage, fleet } = h.queries;
      const period = loadedValue(usage);
      const used = period !== null && totalTokens(period.total) > 0;
      const measure = used ? shownMeasure(period, route.search.measure) : null;

      return h.div.class("space-y-5 text-sm").children(
        AsyncResult.isInitial(usage) && paneLoadingMark(h),
        UsageSummary(h, {
          key: "summary",
          props: { owner, route, titleClass: "font-semibold" },
        }),
        measure !== null &&
          period !== null &&
          period.topSessions[measure].length > 0 &&
          TopSessions(h, {
            period,
            measure,
            names: { snapshot, fleet: currentFleet(fleet) },
            project: route.params.projectId,
          }),
      );
    },
  })
  .pipe(Component.provide(ReadUsage.layer));
