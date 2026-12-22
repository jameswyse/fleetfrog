import { Effect, Layer, Semaphore } from "effect";

import { HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { OwnerClient, type ClientError } from "#/rpc/OwnerClient.ts";

import { ArrangeGroups, DeleteGroup, SaveGroup } from "../groups/groupCommands.ts";
import { SaveState } from "../settings/SaveState.ts";

import type { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";

import type { GroupMember } from "../groups/groupMembers.ts";
import type { Snapshot } from "./directoryModel.ts";

export function groupedProjects({ projects, directory }: Snapshot): ReadonlyArray<GroupMember> {
  const appearances = new Map(directory.appearances.map((item) => [item.projectId, item]));

  return projects.map(({ projectId, name }) => {
    const { groupId = null, icon = null } = appearances.get(projectId) ?? {};

    return { id: projectId, name, groupId, art: { _tag: "Project", icon } };
  });
}

const unconfirmed = new HubRequestUnconfirmed().message;

const refusals: Partial<Record<ClientError["_tag"], string>> = {
  Conflict: "Not saved. Another group has that name. Choose a different one.",
  Denied: "Not saved. You don't have access to these projects. Sign in again.",
};

export const projectGroupCommands = (owner: string) => {
  const change = Effect.map(
    OwnerClient,
    (api) => (input: DirectoryChange) =>
      api
        .write(owner, (client) => client.arrange(input))
        .pipe(
          Effect.match({
            onSuccess: () => SaveState.Saved(),
            onFailure: (error) =>
              SaveState.Failed({ message: refusals[error._tag] ?? unconfirmed }),
          }),
        ),
  );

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
      Effect.gen(function* () {
        const send = yield* change;
        const lock = yield* Semaphore.make(1);

        return ({ groupIds }) =>
          send({ _tag: "ArrangeGroups", groupIds }).pipe(lock.withPermits(1));
      }),
    ),
  );
};
