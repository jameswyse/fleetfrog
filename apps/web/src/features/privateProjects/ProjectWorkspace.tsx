import { useCallback } from "react";

import { BrowserHost } from "effect/ui/html";

import { mountReactOwnerPage } from "#/features/privateProjects/mountReactOwnerPage.ts";
import { projectOwner } from "#/features/privateProjects/projectOwner.ts";
import { Projects } from "#/features/privateProjects/Projects.ts";
import { useSession } from "#/rpc/session.ts";

export function ProjectWorkspace({ groups = false }: { readonly groups?: boolean }) {
  const owner = projectOwner(useSession());

  const mount = useCallback(
    (container: HTMLDivElement | null) =>
      container === null || owner === null
        ? undefined
        : mountReactOwnerPage(BrowserHost.mount(Projects, { owner, groups }, container)),
    [owner, groups],
  );

  return owner === null ? null : (
    <>
      <title>{groups ? "Project groups" : "Projects"} · FleetFrog</title>
      <div className="flex flex-1 flex-col" key={owner} ref={mount} />
    </>
  );
}
