import { Schema } from "effect";

import { isWithin } from "../domain/cloneDestination.ts";
import { ProjectLocation } from "./projectReference.ts";

import type { Project, ProjectSnapshot } from "./projectSnapshot.ts";

export function linkedFolders(project: Project) {
  return project.references.flatMap(({ target }) =>
    target._tag === "Folder"
      ? [{ project: project.projectId, machineId: target.machineId, path: target.path }]
      : [],
  );
}

const isFolderPath = Schema.is(ProjectLocation.fields.path);

export function locateProjects(snapshot: ProjectSnapshot, { machineId, path }: ProjectLocation) {
  const matches = snapshot.projects.flatMap(({ projectId, name, references, links }) => {
    const folders = references.flatMap(({ target, ...folder }) =>
      target._tag === "Folder" && target.machineId === machineId && isWithin(path, target.path)
        ? [{ ...folder, path: target.path }]
        : [],
    );

    const repositories = links.flatMap((repository) => {
      const copies = repository.copies.filter(
        (copy) =>
          copy.machineId === machineId && isFolderPath(copy.path) && isWithin(path, copy.path),
      );

      return copies.length ? [{ ...repository, copies }] : [];
    });

    return folders.length || repositories.length
      ? [{ projectId, name, folders, links: repositories }]
      : [];
  });

  return {
    machineId,
    machine: snapshot.machines.find((item) => item.machineId === machineId)?.label ?? null,
    matches,
  };
}
