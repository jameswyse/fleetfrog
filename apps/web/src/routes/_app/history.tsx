import { useCallback } from "react";

import { createFileRoute, redirect } from "@tanstack/react-router";
import { Effect, Fiber, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";

import { History } from "#/features/history/History.ts";
import { projectOwner } from "#/features/privateProjects/projectOwner.ts";
import { settledSession, useSession } from "#/rpc/session.ts";

function mountHistory(owner: string | null, container: HTMLDivElement | null) {
  if (container === null || owner === null) {
    return undefined;
  }

  const app = BrowserHost.mount(History, { owner }, container).pipe(
    Layer.launch,
    Effect.withTracerEnabled(false),
    Effect.runFork,
  );

  return () => {
    Effect.runFork(Fiber.interrupt(app));
  };
}

function HistoryRoute() {
  const owner = projectOwner(useSession());

  const mount = useCallback(
    (container: HTMLDivElement | null) => mountHistory(owner, container),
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
