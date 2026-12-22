import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";

import { Hub, HubRequestFailed, HubRequestUnconfirmed, type HubRequestError } from "#/rpc/Hub.ts";
import {
  RepositoryHistory,
  type RepositoryActivity,
  type RepositoryUsage,
} from "@fleetfrog/protocol/domain/repositoryHistory";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { instant } from "../sessions/sessionsView.ts";
import { usageDates } from "../usage/readUsage.ts";
import { amountText } from "../usage/usageLabels.ts";
import { defaultRange } from "../usage/usageView.ts";

import type { Repository } from "@fleetfrog/protocol/domain/fleet";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { GridOptions } from "./gridLayout.ts";

export class ReadRepositoryHistory extends Query.Service<ReadRepositoryHistory>()(
  "web/ReadRepositoryHistory",
  {
    args: { owner: UserId, mode: Schema.Literals(["activity", "usage"]) },
    success: RepositoryHistory,
    error: Schema.Union([HubRequestFailed, HubRequestUnconfirmed]),
    staleTime: 0,
    idleTimeToLive: 0,
    refetchInterval: "1 minute",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) =>
      Effect.fnUntraced(function* ({ owner, mode }) {
        const view =
          mode === "activity"
            ? { _tag: "Activity" as const }
            : { _tag: "Usage" as const, ...(yield* usageDates({ range: defaultRange })) };

        return yield* hub.request((client) => client.ReadRepositoryHistory({ owner, view }));
      }),
    ),
  );
}

type Cell = RepositoryActivity | RepositoryUsage;

export function historyGrid(
  { history, fleet }: typeof GridOptions.Type,
  result: AsyncResult.AsyncResult<RepositoryHistory, HubRequestError>,
) {
  if (!history || history.mode === "git") {
    return null;
  }

  const { mode } = history;
  const report = AsyncResult.isSuccess(result) ? result.value : null;
  const loading = AsyncResult.isFailure(result) ? "History unavailable" : "Loading…";
  const rows = new Map<RepositoryKey, Map<string, Cell>>();
  const ranks = new Map<RepositoryKey, number>();
  const totals = new Map<RepositoryKey, string>();
  const counting = report?._tag === "Usage" && report.cells.some((cell) => cell.counting);
  let omitted = false;
  const machines = new Set<string>(fleet.machines.map((machine) => machine.id));
  const repositories = new Set(fleet.repositories.map((repository) => repository.key));

  if (report) {
    for (const cell of report.cells) {
      if (!machines.has(cell.machine) || !repositories.has(cell.repository)) {
        omitted = true;
        continue;
      }

      const row = rows.get(cell.repository) ?? new Map<string, Cell>();
      row.set(cell.machine, cell);
      rows.set(cell.repository, row);
    }

    for (const { key } of fleet.repositories) {
      const cells = rows.get(key);
      let value = 0;
      let unpriced = 0;
      let sessions = 0;

      for (const cell of cells?.values() ?? []) {
        if ("session" in cell) {
          value = Math.max(value, instant(cell.activeAt)?.epochMilliseconds ?? 0);
        } else {
          sessions += cell.sessions;
          value += cell.cost ?? 0;
          unpriced += cell.unpriced;
        }
      }

      if (cells) {
        ranks.set(key, value);
      }

      if (mode === "usage" && (!cells || sessions > 0)) {
        totals.set(key, amountText("cost", { value, unpriced }, "whole"));
      }
    }
  }

  const empty = mode === "activity" ? "No sessions" : "No usage";

  return {
    mode,
    rows,
    omitted,
    counting,
    totals,
    now: AsyncResult.isSuccess(result) ? result.timestamp : 0,
    rank: ({ key }: Repository) => -(ranks.get(key) ?? -1),
    empty: report ? empty : loading,
    status: report === null ? loading : counting ? "Still counting. " : "",
  };
}

export function visibleHistoryGrid(
  history: ReturnType<typeof historyGrid>,
  visible: ReadonlyArray<Repository>,
) {
  if (!history) {
    return null;
  }

  let largest = 0;

  if (history.mode === "usage") {
    for (const { key } of visible) {
      for (const cell of history.rows.get(key)?.values() ?? []) {
        if ("cost" in cell) {
          largest = Math.max(largest, cell.cost ?? 0);
        }
      }
    }
  }

  return { ...history, largest };
}

export type HistoryGrid = ReturnType<typeof visibleHistoryGrid>;
