import { Duration } from "effect";

import { holding } from "./alertAnswer.ts";

import type { AlertCondition } from "@fleetfrog/protocol/domain/alert";

import type { HoldingAnswer } from "./alertAnswer.ts";

export const testAnswer = (
  subject: string,
  {
    condition = "integration-not-working",
    ...changes
  }: Partial<Omit<HoldingAnswer, "state" | "subject">> & {
    readonly condition?: AlertCondition;
  } = {},
) =>
  holding(
    { condition, subject },
    {
      title: `${subject} isn't working`,
      detail: "Every read failed",
      fixPath: "/settings",
      machineId: null,
      after: Duration.zero,
      ...changes,
    },
  );
