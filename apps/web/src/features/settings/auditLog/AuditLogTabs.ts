import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { LiveRuns } from "#/rpc/Hub.ts";
import { PageTabs } from "#/ui/PageTabs.ts";

export const AuditLogTabs = Html.component({
  name: "AuditLogTabs",
  props: Schema.Struct({ route: AppRoute.subset(["AuditLog", "Running"]) }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { runs: { query: LiveRuns, args: () => ({}) } },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { route } = h.props;
    const { batch: _, ...search } = route.search;
    const { runs } = h.queries;
    const running = AsyncResult.isSuccess(runs) ? runs.value.activeBatches.length : 0;

    return PageTabs(h, {
      label: "Audit log",
      tabs: [
        {
          label: "History",
          href: AppRoute.AuditLog.href({ search }),
          current: route._tag === "AuditLog",
        },
        {
          label: "Running",
          href: AppRoute.Running.href({ search }),
          current: route._tag === "Running",
          ...(running > 0 && { total: running }),
        },
      ],
    });
  },
});
