import { Effect } from "effect";

import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { AutomationStore } from "./automationStore.ts";
import { CleanupStore } from "./cleanupStore.ts";
import { PollingStore } from "./pollingStore.ts";
import { PriceStore } from "./priceStore.ts";
import { TraceStore } from "./traceStore.ts";

import type { AutomationPatch, AutomationSettings } from "@fleetfrog/protocol/domain/automation";
import type { CleanupChange } from "@fleetfrog/protocol/domain/cleanup";
import type { SharedEvent } from "@fleetfrog/protocol/domain/hubEvent";
import type { PriceChange, SetPrices } from "@fleetfrog/protocol/domain/modelPrices";
import type { PollingPatch } from "@fleetfrog/protocol/domain/polling";
import type { TraceSettings } from "@fleetfrog/protocol/domain/tracing";

import type { StorageError } from "../persistence/storageFailure.ts";

export type RecordChange<R, E = never> = (
  event: SharedEvent,
) => Effect.Effect<void, StorageError | E, R>;

type Check<A, E> = (current: A) => Effect.Effect<void, E>;

export const changeSettings = Effect.gen(function* () {
  const tracing = yield* TraceStore;
  const polling = yield* PollingStore;
  const cleanup = yield* CleanupStore;
  const automation = yield* AutomationStore;
  const prices = yield* PriceStore;
  const notices = yield* ChangeNotices;

  return <R>(record: RecordChange<R>) => ({
    SetTracing: <E = never>(next: TraceSettings, check?: Check<TraceSettings, E>) =>
      tracing.update(next, ({ enabled }) => record({ _tag: "TracingChanged", enabled }), check),
    UpdatePolling: <E = never>(patch: PollingPatch, check?: Check<unknown, E>) =>
      polling.update(patch, (applied) => record({ _tag: "PollingChanged", patch: applied }), check),
    UpdateCleanup: <E = never>(change: CleanupChange, check?: Check<unknown, E>) =>
      cleanup.update(
        change,
        (applied) => record({ _tag: "CleanupChanged", change: applied }),
        check,
      ),
    UpdateAutomation: <E = never>(patch: AutomationPatch, check?: Check<AutomationSettings, E>) =>
      automation.update(
        patch,
        (applied) => record({ _tag: "AutomationChanged", patch: applied }),
        check,
      ),
    UpdatePrice: <E = never>(change: PriceChange, check?: Check<SetPrices, E>) =>
      prices
        .update(change, (applied) => record({ _tag: "PriceChanged", ...applied }), check)
        .pipe(Effect.andThen(notices.publish("everyone", ["sessions"]))),
  });
});
