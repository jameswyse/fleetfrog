import { DateTime, Duration, Effect } from "effect";

import { Alerts } from "../alerts/alerts.ts";
import { checkoutAnswers } from "../alerts/checkoutConditions.ts";
import { machineAnswers } from "../alerts/machineConditions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";

export const seedAlerts = Effect.gen(function* () {
  const fleet = yield* FleetFeed.use(({ current }) => current("admin"));
  const now = yield* DateTime.now;
  const since = DateTime.subtract(now, { hours: 7 });

  const answers = [
    ...machineAnswers(fleet, { now, hubStartedAt: since, tailscaleCurrent: true }),
    ...checkoutAnswers(fleet),
  ].map((answer) =>
    answer.state === "holds" ? { ...answer, since, after: Duration.zero } : answer,
  );

  yield* Alerts.use(({ settle }) => settle(answers));
});
