import { createFileRoute, redirect } from "@tanstack/react-router";

import { projectOwner } from "#/features/privateProjects/projectOwner.ts";
import { ProjectWorkspace } from "#/features/privateProjects/ProjectWorkspace.tsx";
import { settledSession } from "#/rpc/session.ts";

export const Route = createFileRoute("/_app/projects")({
  beforeLoad: async () => {
    if (projectOwner(await settledSession()) === null) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: () => <ProjectWorkspace />,
});
