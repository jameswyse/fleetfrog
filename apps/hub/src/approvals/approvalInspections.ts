import { Clock, Deferred, Duration, Effect, PubSub, type Semaphore, Stream } from "effect";

import { inspectInBackground } from "../agents/inspectCheckout.ts";

import type { InspectionResult } from "@fleetfrog/protocol/domain/trash";

import type { InspectedCheckout } from "../agents/inspectCheckout.ts";

const freshFor = Duration.toMillis(Duration.minutes(1));
const heldFor = Duration.toMillis(Duration.minutes(30));

interface HeldCheck {
  readonly scan: string;
  readonly startedAt: number;
  readonly running: boolean;
  readonly result: InspectionResult | null;
}

export interface FolderCheck {
  readonly scan: string;
  readonly selection: InspectedCheckout;
}

export const approvalInspections = Effect.gen(function* () {
  const inspect = yield* inspectInBackground;
  const finished = yield* PubSub.sliding<void>({ capacity: 1, replay: 1 });
  const held = new Map<string, HeldCheck>();

  const start = Effect.fnUntraced(function* (
    request: string,
    { scan, selection }: FolderCheck,
    opened: boolean | "confirm",
    limit?: Semaphore.Semaphore,
  ) {
    const now = yield* Clock.currentTimeMillis;

    for (const [id, { running, startedAt }] of held) {
      if (!running && now - startedAt > heldFor) {
        held.delete(id);
      }
    }

    const last = held.get(request);

    if (last?.running) {
      return;
    }

    const tryAgain =
      opened === "confirm" ||
      (opened &&
        last !== undefined &&
        (last.result?._tag === "Failed" || now - last.startedAt > freshFor));

    if (last?.scan === scan && !tryAgain) {
      return;
    }

    const check = { scan, startedAt: now };
    held.set(request, { ...check, running: true, result: last?.result ?? null });

    const confirmed = opened === "confirm" ? yield* Deferred.make<void>() : undefined;
    yield* inspect(
      selection,
      (result) =>
        Effect.suspend(() => {
          held.set(request, { ...check, running: false, result });

          const notify = PubSub.publish(finished, undefined);

          return confirmed
            ? Effect.andThen(notify, Deferred.succeed(confirmed, undefined))
            : notify;
        }),
      limit,
    );

    if (confirmed) {
      yield* Deferred.await(confirmed);
    }
  });

  return {
    start,
    latest: (request: string, scan: string) => {
      const last = held.get(request);

      return {
        result: last?.result ?? null,
        checking: last === undefined || last.running || last.scan !== scan,
      };
    },
    finished: Stream.fromPubSub(finished),
  };
});

export type ApprovalInspections = Effect.Success<typeof approvalInspections>;
