import { RunActivity } from "../actions/RunActivity.ts";
import { activeRunOn, unfinishedCloneFor } from "../actions/runLookup.ts";
import { CellContent } from "./CellContent.ts";
import { cellFor } from "./cellSummary.ts";
import { rowKeys } from "./renamedRepositories.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

export function machineCell<M>(
  h: Html.H<M>,
  options: {
    readonly repository: Repository;
    readonly machine: Machine;
    readonly runs: RunsSnapshot;
    readonly align: "Start" | "Center";
    readonly compact?: boolean;
    readonly absent: View.Input<M>;
  },
): View.Input<M> {
  const { repository, machine, runs, align, absent } = options;
  const cell = cellFor(repository, machine.id);

  if (cell !== null) {
    const run = activeRunOn(runs, cell.entries);

    const activity =
      run === undefined
        ? null
        : h.span
            .class("mt-0.5 block text-xs")
            .children(RunActivity(h, { run, layout: "Inline", align }));

    return h.span
      .class("block w-full min-w-0")
      .children(CellContent(h, { cell, align, activity, compact: options.compact ?? false }));
  }

  if (machine.lastDiscoveryAt === null) {
    return h.span.class("text-ink-muted italic").children("Not scanned");
  }

  const clone = unfinishedCloneFor(runs, {
    machineId: machine.id,
    repositoryKeys: rowKeys(repository),
  });

  if (clone === undefined) {
    return absent;
  }

  return clone.state._tag === "Finished"
    ? h.span.class("text-xs font-medium text-danger").children("Clone failed")
    : h.span
        .class("block w-full min-w-0 text-xs")
        .children(RunActivity(h, { run: clone, layout: "Stacked", align }));
}
