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
  let latest: GridSession | undefined;

  for (const { machineId, checkout } of entries) {
    const session = sessions.folders?.get(JSON.stringify([machineId, checkout.path]));

    if (
      session &&
      (!latest || session.activeAt.epochMilliseconds > latest.activeAt.epochMilliseconds)
    ) {
      latest = session;
    }
  }

  if (!latest) {
    return h.span
      .class("text-xs text-ink-muted")
      .children(
        sessions.folders
          ? [
              h.span.attr("aria-hidden", "true").children("·"),
              h.span.class("sr-only").children(sessions.empty),
            ]
          : sessions.empty,
      );
  }

  const title = latest.title ?? "Untitled session";

  return h.span
    .class("block w-full min-w-0")
    .attr("title", title + "\n" + latest.folder)
    .children(
      h.span
        .class("block truncate text-[0.8125rem]")
        .children(
          agentNames[latest.tool],
          " · ",
          RelativeTime(h, { key: latest.session, props: { at: latest.activeAt, format: "age" } }),
        ),
      h.span.class("mt-0.5 block truncate text-xs text-ink-muted").children(title),
      h.span.class("sr-only").children(" in " + latest.folder),
    );
}
