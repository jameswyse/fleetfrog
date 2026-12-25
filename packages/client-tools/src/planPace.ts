import { DateTime, Schema } from "effect";

import { LimitWindow, paceWhenRead, PlanLimits } from "@fleetfrog/protocol/domain/limits";

const PacedLimits = PlanLimits.mapFields((fields) => ({
  ...fields,
  windows: Schema.Array(
    Schema.Struct({ ...LimitWindow.fields, runsOutAt: Schema.NullOr(Schema.DateTimeUtc) }),
  ),
}));

const encodePlans = Schema.encodeSync(Schema.toCodecJson(Schema.Array(PacedLimits)));

export const describePlans = (accounts: ReadonlyArray<typeof PlanLimits.Type>) =>
  encodePlans(
    accounts.map((account) => {
      const answeredAt = DateTime.toEpochMillis(account.readAt) + account.ageSeconds * 1000;

      return {
        ...account,
        windows: account.windows.map((window) => ({
          ...window,
          runsOutAt: paceWhenRead(window, account.readAt, answeredAt)?.runsOutAt ?? null,
        })),
      };
    }),
  );
