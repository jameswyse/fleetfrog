import { useCallback } from "react";

import { createFileRoute, redirect, useSearch } from "@tanstack/react-router";
import { Effect, Fiber, Layer, Schema } from "effect";
import { BrowserHost } from "effect/ui/html";

import { shouldRefreshSlowly } from "#/features/preferences/preferences.ts";
import { projectOwner } from "#/features/privateProjects/projectOwner.ts";
import { Projects } from "#/features/privateProjects/Projects.ts";
import { settledSession, useSession } from "#/rpc/session.ts";

function mountProjects(
  owner: string | null,
  container: HTMLDivElement | null,
  options: { slower: boolean; groups: boolean },
) {
  if (container === null || owner === null) {
    return undefined;
  }

  const app = BrowserHost.mount(Projects, { owner, ...options }, container).pipe(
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

  const groups = useSearch({ from: "/_app/projects" }).groups === 1;

  const mount = useCallback(
    (container: HTMLDivElement | null) =>
      mountProjects(owner, container, { slower: shouldRefreshSlowly(), groups }),
    [owner, groups],
  );

  return owner === null ? null : (
    <>
      <title>Projects · FleetFrog</title>
      <div className="flex flex-1 flex-col" key={owner} ref={mount} />
    </>
  );
}

export const Route = createFileRoute("/_app/projects")({
  validateSearch: Schema.toStandardSchemaV1(
    Schema.Struct({ groups: Schema.optionalKey(Schema.Number) }),
  ),
  beforeLoad: async () => {
    if (projectOwner(await settledSession()) === null) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: ProjectsRoute,
});
