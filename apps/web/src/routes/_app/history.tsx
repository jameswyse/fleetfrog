import { useCallback } from "react";

import { createFileRoute, redirect } from "@tanstack/react-router";
import { BrowserHost } from "effect/ui/html";

import { History } from "#/features/history/History.ts";
import { mountReactOwnerPage } from "#/features/privateProjects/mountReactOwnerPage.ts";
import { projectOwner } from "#/features/privateProjects/projectOwner.ts";
import { settledSession, useSession } from "#/rpc/session.ts";

function HistoryRoute() {
  const owner = projectOwner(useSession());

  const mount = useCallback(
    (container: HTMLDivElement | null) =>
      container === null || owner === null
        ? undefined
        : mountReactOwnerPage(BrowserHost.mount(History, { owner }, container)),
    [owner],
  );

  return owner === null ? null : (
    <>
      <title>History · FleetFrog</title>
      <div key={owner} ref={mount} />
    </>
  );
}

export const Route = createFileRoute("/_app/history")({
  beforeLoad: async () => {
    if (projectOwner(await settledSession()) === null) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: HistoryRoute,
});
