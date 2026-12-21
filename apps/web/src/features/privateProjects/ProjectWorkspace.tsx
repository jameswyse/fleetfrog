import { useCallback } from "react";

import { Effect, Fiber, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";

import { shouldRefreshSlowly } from "#/features/preferences/preferences.ts";
import { projectOwner } from "#/features/privateProjects/projectOwner.ts";
import { Projects } from "#/features/privateProjects/Projects.ts";
import { useSession } from "#/rpc/session.ts";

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

export function ProjectWorkspace({ groups = false }: { readonly groups?: boolean }) {
  const owner = projectOwner(useSession());

  const mount = useCallback(
    (container: HTMLDivElement | null) =>
      mountProjects(owner, container, { slower: shouldRefreshSlowly(), groups }),
    [owner, groups],
  );

  return owner === null ? null : (
    <>
      <title>{groups ? "Project groups" : "Projects"} · FleetFrog</title>
      <div className="flex flex-1 flex-col" key={owner} ref={mount} />
    </>
  );
}
