import { AsyncResult } from "effect/reactivity";

import {
  type LoadingReason,
  pageLoadingMark,
  paneLoadingMark,
  settingsLoadingMark,
} from "./Loading.ts";

import type { Html } from "effect/ui/html";

import type { HubState } from "#/rpc/Hub.ts";

function hubNotice<M>(h: Html.H<M>, title: string, text: string) {
  return h.div
    .class("mx-auto max-w-md px-4 py-24 text-center")
    .children(
      h.h2.class("text-lg font-semibold").children(title),
      h.p.class("mt-2 text-sm text-ink-muted").children(text),
    );
}

const loadingMarks = {
  page: pageLoadingMark,
  settings: settingsLoadingMark,
  pane: paneLoadingMark,
};

export function waitingForHub<M>(
  h: Html.H<M>,
  hub: AsyncResult.AsyncResult<HubState>,
  place: keyof typeof loadingMarks,
  reason: LoadingReason,
) {
  const status = AsyncResult.isSuccess(hub) ? hub.value.status : "Connecting";

  switch (status) {
    case "Connecting":
    case "Live":
      return loadingMarks[place](h, reason);
    case "Restarting":
      return hubNotice(
        h,
        "Waiting for the hub to restart",
        "This page will open by itself when the hub starts again.",
      );
    case "Reconnecting":
      return hubNotice(
        h,
        "Can't reach the hub",
        "The dashboard will reconnect as soon as the hub is running again.",
      );
    case "Outdated":
      return hubNotice(h, "FleetFrog was updated", "Reload to open this page.");

    default: {
      const _exhaustive: never = status;

      return _exhaustive;
    }
  }
}
