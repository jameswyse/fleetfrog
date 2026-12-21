import { useCallback } from "react";

import { createFileRoute, redirect } from "@tanstack/react-router";
import { Effect, Fiber, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";

import { projectOwner } from "#/features/privateProjects/projectOwner.ts";
import { Projects } from "#/features/privateProjects/Projects.ts";
import { settledSession, useSession } from "#/rpc/session.ts";

function mountProjects(owner: string | null, container: HTMLDivElement | null) {
  if (container === null || owner === null) {
    return undefined;
  }

  const app = BrowserHost.mount(Projects, { owner }, container).pipe(
    Layer.launch,
    Effect.withTracerEnabled(false),
    Effect.runFork,
  );

  return () => {
    Effect.runFork(Fiber.interrupt(app));
  };
}

function ProjectsRoute() {
  const owner = projectOwner(useSession());

  const mount = useCallback(
    (container: HTMLDivElement | null) => mountProjects(owner, container),
    [owner],
  );

  return owner === null ? null : (
    <>
      <title>Projects · FleetFrog</title>
      <div className="flex flex-1 flex-col" key={owner} ref={mount} />
    </>
  );
}

export const Route = createFileRoute("/_app/projects")({
  beforeLoad: async () => {
    if (projectOwner(await settledSession()) === null) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: ProjectsRoute,
});
