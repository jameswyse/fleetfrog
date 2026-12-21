import { createFileRoute, redirect } from "@tanstack/react-router";

import { projectOwner } from "#/features/privateProjects/projectOwner.ts";
import { ProjectWorkspace } from "#/features/privateProjects/ProjectWorkspace.tsx";
import { SettingsLayout } from "#/features/settings/SettingsLayout.tsx";
import { settledSession, useRole } from "#/rpc/session.ts";

function ProjectGroups() {
  const workspace = <ProjectWorkspace groups />;

  return useRole() === "admin" ? <SettingsLayout>{workspace}</SettingsLayout> : workspace;
}

export const Route = createFileRoute("/_app/settings_/groups")({
  beforeLoad: async () => {
    if (projectOwner(await settledSession()) === null) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: ProjectGroups,
});
