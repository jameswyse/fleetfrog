import { Context, Equal, Layer, type Effect } from "effect";

import {
  RunnerPrices,
  sameRunner,
  type RunnerPriceChange,
} from "@fleetfrog/protocol/domain/runnerPrices";

import { JsonColumn } from "../persistence/database.ts";
import { storedSettings, type StoredSettings } from "./storedSettings.ts";

import type { RecordChange } from "./changeSettings.ts";

export function saveRunnerPrice<R, E = never>(
  store: StoredSettings<RunnerPrices, RunnerPriceChange>,
  change: RunnerPriceChange,
  record: RecordChange<R>,
  check?: (current: RunnerPrices) => Effect.Effect<void, E>,
) {
  return store.update(
    change,
    (applied) => record({ _tag: "RunnerPriceChanged", ...applied }),
    check,
  );
}

export class RunnerPriceStore extends Context.Service<
  RunnerPriceStore,
  StoredSettings<RunnerPrices, RunnerPriceChange>
>()("fleetfrog/RunnerPriceStore") {
  static readonly layer = Layer.effect(this)(
    storedSettings(
      "runner_prices_json",
      JsonColumn(RunnerPrices),
      [],
      (current, change: RunnerPriceChange) => {
        const { runner, price } = change;
        const others = current.filter((set) => !sameRunner(set.runner, runner));

        const next =
          price === null
            ? others
            : [...others, { runner, price }].toSorted((a, b) =>
                a.runner.name.localeCompare(b.runner.name),
              );

        return Equal.equals(next, current) ? null : { next, applied: change };
      },
    ),
  );
}
