import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Query } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { sectionBody, titleHeading } from "#/ui/sectionBand.ts";
import { everyActivity } from "@fleetfrog/protocol/domain/activity";
import { SessionList } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { describeBatch } from "../actions/actionCopy.ts";
import { instant, sessionTitle } from "../sessions/sessionsView.ts";
import { LiveActivity } from "../settings/auditLog/liveActivity.ts";

import type { DateTime } from "effect";

const recentLimit = 4;
const linkClass = "text-accent-text underline-offset-2 hover:underline";

export class ReadMachineSessions extends Query.Service<ReadMachineSessions>()(
  "Fleet/machineSessions",
  {
    args: { owner: Schema.String, machineId: MachineId },
    success: SessionList.fields.sessions,
    error: ClientError,
    ...pushed,
    reactivityKeys: () => ["sessions"],
    idleTimeToLive: "30 seconds",
  },
) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, machineId }) =>
      OwnerClient.use((api) =>
        api.request(owner, (client) =>
          client("Sessions", {
            machines: [machineId],
            order: "active",
            startedBy: null,
            limit: recentLimit,
          }),
        ),
      ).pipe(Effect.map(({ sessions }) => sessions)),
    ),
  );
}

interface ActivityRow {
  readonly id: string;
  readonly label: string;
  readonly href: string;
  readonly at: DateTime.Utc | null;
}

function activityPanel<M>(
  h: Html.H<M>,
  {
    title,
    link,
    href,
    rows,
    status,
  }: {
    readonly title: string;
    readonly link: string;
    readonly href: string;
    readonly rows: ReadonlyArray<ActivityRow>;
    readonly status: string;
  },
) {
  return h.section.class("min-w-0").children(
    h.div
      .class(`${titleHeading} justify-between gap-3`)
      .children(
        h.h3.class("text-base font-semibold").children(title),
        h.a.attr("href", href).class(`text-sm ${linkClass}`).children(link),
      ),
    rows.length > 0
      ? h.ul.class(`${sectionBody} divide-y divide-line`).children(
          rows.map(({ id, label, href: rowHref, at }) =>
            h.li
              .key(id)
              .class("flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-4 py-2.5")
              .children(
                h.a
                  .attrs({ href: rowHref, dir: "auto" })
                  .class(`min-w-0 flex-1 max-xs:basis-full wrap-anywhere font-medium ${linkClass}`)
                  .children(label),
                at &&
                  h.span
                    .class("shrink-0 max-xs:shrink text-sm text-ink-muted")
                    .children(RelativeTime(h, { key: id, props: { at } })),
              ),
          ),
        )
      : h.p.class(`${sectionBody} px-4 py-3 text-sm text-ink-muted`).children(status),
  );
}

export const MachineActivity = Html.component({
  name: "MachineActivity",
  props: Schema.Struct({ machineId: MachineId, owner: Schema.NullOr(Schema.String) }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    actions: {
      query: LiveActivity,
      args: ({ props: { machineId } }) => ({
        filter: { ...everyActivity, kinds: ["Git"] as const, machineIds: [machineId] },
        limit: recentLimit,
      }),
    },
    sessions: {
      query: ReadMachineSessions,
      args: ({ props: { owner, machineId } }) =>
        owner === null ? undefined : { owner, machineId },
    },
  },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const { machineId, owner } = h.props;
      const { actions, sessions } = h.queries;
      const state = AsyncResult.isSuccess(actions) ? actions.value : null;
      const search = { machines: [machineId] };

      const recentActions =
        state?._tag === "Ready"
          ? state.value.entries
              .filter((entry) => entry._tag === "Batch")
              .map(({ batch }) => ({
                id: batch.id,
                label: describeBatch(batch),
                href: AppRoute.AuditLog.href({ search: { ...search, batch: batch.id } }),
                at: batch.requestedAt,
              }))
          : [];

      const recentSessions = AsyncResult.isSuccess(sessions)
        ? sessions.value.map((entry) => ({
            id: entry.session,
            label: sessionTitle(entry),
            href: AppRoute.Session.href({ params: { session: entry.session } }),
            at: instant(entry.activeAt),
          }))
        : [];

      return h.div.class("grid gap-5 @3xl:grid-cols-2").children(
        activityPanel(h, {
          title: "Recent actions",
          link: "Audit log",
          href: AppRoute.AuditLog.href({ search }),
          rows: recentActions,
          status:
            state === null
              ? "Loading actions…"
              : state._tag === "Failed"
                ? "Couldn’t load actions."
                : "No recent actions.",
        }),
        owner !== null &&
          activityPanel(h, {
            title: "Recent sessions",
            link: "All sessions",
            href: AppRoute.Sessions.href({ search }),
            rows: recentSessions,
            status: AsyncResult.match(sessions, {
              onInitial: () => "Loading sessions…",
              onFailure: () => "Couldn’t load sessions.",
              onSuccess: () => "No recent sessions.",
            }),
          }),
      );
    },
  })
  .pipe(Component.provide([LiveActivity.layer, ReadMachineSessions.layer]));
