import { Effect, Layer, Semaphore } from "effect";

import { HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { OwnerClient, type ClientError } from "#/rpc/OwnerClient.ts";

import { ArrangeGroups, DeleteGroup, SaveGroup } from "../groups/groupCommands.ts";
import { SaveState } from "../settings/SaveState.ts";
import { projectTitle } from "./projectLabels.ts";

import type { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";

import type { GroupMember } from "../groups/groupMembers.ts";
import type { Snapshot } from "./directoryModel.ts";

export function groupedProjects(snapshot: Snapshot): ReadonlyArray<GroupMember> {
  const { projects, directory } = snapshot;
  const appearances = new Map(directory.appearances.map((item) => [item.projectId, item]));

  return projects.map((project) => {
    const { groupId = null, icon = null } = appearances.get(project.projectId) ?? {};

    return {
      id: project.projectId,
      name: projectTitle(snapshot, project),
      groupId,
      art: { _tag: "Project", icon },
    };
  });
}

const unconfirmed = new HubRequestUnconfirmed().message;

const refusals: Partial<Record<ClientError["_tag"], string>> = {
  Conflict: "Not saved. Another group has that name. Choose a different one.",
  ProjectsUnavailable: "Not saved. Projects aren't available right now. Try again in a moment.",
  Denied: "Not saved. You don't have access to these projects. Sign in again.",
};

export const projectGroupCommands = (owner: string) => {
  const change = Effect.gen(function* () {
    const api = yield* OwnerClient;
    const lock = yield* Semaphore.make(1);

    return (input: DirectoryChange) =>
      api
        .write(owner, (client) => client.arrange(input).pipe(lock.withPermits(1)))
        .pipe(
          Effect.match({
            onSuccess: () => SaveState.Saved(),
            onFailure: (error) =>
              SaveState.Failed({ message: refusals[error._tag] ?? unconfirmed }),
          }),
        );
  });

  return Layer.mergeAll(
    SaveGroup.toLayer(
      Effect.map(
        change,
        (send) =>
          ({ group, members }) =>
            send({ _tag: "SaveGroup", group, projects: members }),
      ),
    ),
    DeleteGroup.toLayer(
      Effect.map(
        change,
        (send) =>
          ({ groupId }) =>
            send({ _tag: "DeleteGroup", groupId }),
      ),
    ),
    ArrangeGroups.toLayer(
      Effect.map(
        change,
        (send) =>
          ({ groupIds }) =>
            send({ _tag: "ArrangeGroups", groupIds }),
      ),
    ),
  );
};
