import { Effect, Schema, Stream } from "effect";
import { Query } from "effect/ui";

import { Hub } from "./Hub.ts";
import { ServedDashboard } from "./ServedDashboard.ts";

const DashboardVersionState = Schema.Literals(["Current", "Replaced", "Incompatible"]);

const makeDashboardVersion = Effect.gen(function* () {
  const hub = yield* Hub;
  const { isReplaced } = yield* ServedDashboard;

  return () =>
    hub.fleet.pipe(
      Stream.map(({ status }) => status),
      Stream.changes,
      Stream.filter((status) => status === "Live" || status === "Outdated"),
      Stream.mapEffect((status) =>
        Effect.map(isReplaced, (replaced) => {
          if (!replaced) {
            return "Current";
          }

          return status === "Outdated" ? "Incompatible" : "Replaced";
        }),
      ),
    );
});

export class DashboardVersion extends Query.StreamService<DashboardVersion>()(
  "web/DashboardVersion",
  { args: {}, success: DashboardVersionState },
) {
  static readonly layer = this.toLayer(makeDashboardVersion);
}
