import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { Hub, watchResult } from "#/rpc/Hub.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { GridSession } from "@fleetfrog/protocol/dashboard/localWork";

import type { Html } from "effect/ui/html";

import type { MachineCheckout } from "@fleetfrog/protocol/domain/fleet";

const Result = watchResult(Schema.Array(GridSession));

export class GridSessions extends Query.StreamService<GridSessions>()("web/GridSessions", {
  args: { owner: Schema.String },
  success: Result,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ owner }) =>
          hub.watch((client) =>
            client.WatchGridSessions(undefined, { headers: { "x-fleetfrog-owner": owner } }),
          ),
    ),
  );
}

export function sessionByFolder(result: typeof Result.Type | null) {
  if (!result || result._tag === "Failed") {
    return { empty: result ? "Sessions unavailable" : "Loading…", folders: null };
  }

  return {
    empty: "No session",
    folders: new Map(
      result.value.map((session) => [JSON.stringify([session.machine, session.folder]), session]),
    ),
  };
}

export function sessionCell<M>(
  h: Html.H<M>,
  sessions: ReturnType<typeof sessionByFolder>,
  entries: ReadonlyArray<MachineCheckout>,
) {
  return entries.map(({ machineId, checkout }) => {
    const session = sessions.folders?.get(JSON.stringify([machineId, checkout.path]));

    return h.span
      .key(checkout.path)
      .class("block w-full min-w-0 [&+span]:mt-2")
      .attr("title", checkout.path)
      .children(
        entries.length > 1 &&
          h.span.class("block wrap-anywhere text-xs font-medium").children(checkout.directoryName),
        session
          ? [
              h.span
                .class("block text-[0.8125rem] wrap-anywhere")
                .children(
                  agentNames[session.tool],
                  " · ",
                  RelativeTime(h, { key: session.session, props: { at: session.activeAt } }),
                ),
              h.span
                .class("mt-0.5 block text-xs text-ink-muted wrap-anywhere")
                .attr("title", session.title ?? checkout.path)
                .children(session.title ?? checkout.path),
            ]
          : h.span.class("block min-h-[2.375rem] text-xs text-ink-muted").children(sessions.empty),
      );
  });
}
