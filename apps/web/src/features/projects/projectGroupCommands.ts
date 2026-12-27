import { Effect, Layer, Semaphore } from "effect";

import { HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { OwnerClient, type ClientError } from "#/rpc/OwnerClient.ts";
import { SaveState } from "#/ui/SaveState.ts";

import { ArrangeGroups, SaveGroups, type GroupSet } from "../groups/groupCommands.ts";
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
  Conflict:
    "Not saved. Groups changed while you were editing. Reopen View options to see the latest groups.",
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
    SaveGroups.toLayer(
      Effect.map(change, (send) => ({ expected, next, revision }) => {
        const ids = new Set([...Object.keys(expected.members), ...Object.keys(next.members)]);

        const members = Object.fromEntries(
          [...ids].flatMap((id) =>
            expected.members[id] === next.members[id] ? [] : [[id, next.members[id] ?? null]],
          ),
        );

        return send({ _tag: "SaveGroups", revision, groups: next.groups, members });
      }),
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

export function previewProjects(snapshot: Snapshot, draft: GroupSet | undefined): Snapshot {
  if (!draft) {
    return snapshot;
  }

  const previous = new Map(snapshot.directory.appearances.map((item) => [item.projectId, item]));

  const appearances = snapshot.projects.map(({ projectId }) => ({
    projectId,
    icon: null,
    revision: 0,
    ...previous.get(projectId),
    groupId: draft.members[projectId] ?? null,
  }));

  return { ...snapshot, directory: { ...snapshot.directory, groups: draft.groups, appearances } };
}
