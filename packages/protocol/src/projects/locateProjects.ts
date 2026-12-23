import { Schema, SchemaGetter } from "effect";

import { isWithin } from "../domain/cloneDestination.ts";
import { RepositoryKeyFromRemote } from "../domain/repositoryIdentity.ts";
import { ProjectLocation, ReferenceTarget } from "./projectReference.ts";

import type { Project, ProjectSnapshot } from "./projectSnapshot.ts";

export function linkedFolders(project: Project) {
  return project.references.flatMap(({ target }) =>
    target._tag === "Folder"
      ? [{ project: project.projectId, machineId: target.machineId, path: target.path }]
      : [],
  );
}

const JiraKeyFromIssue = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_]*(?:-[0-9]+)?$/u, {
    expected: "a Jira issue key, such as SHOP-123, or a Jira project key",
  }),
).pipe(
  Schema.decodeTo(ReferenceTarget.cases.JiraProject.fields.key, {
    decode: SchemaGetter.transform((issue) => issue.replace(/-.*/u, "").toUpperCase()),
    encode: SchemaGetter.passthrough(),
  }),
);

export const ProjectClue = Schema.Struct({
  path: Schema.optionalKey(ProjectLocation.fields.path),
  machineId: Schema.optionalKey(ProjectLocation.fields.machineId),
  remote: Schema.optionalKey(RepositoryKeyFromRemote),
  jira: Schema.optionalKey(JiraKeyFromIssue),
}).check(
  Schema.makeFilter(
    ({ path, machineId, remote, jira }) =>
      [path, remote, jira].filter((clue) => clue !== undefined).length === 1 &&
      (machineId === undefined || path !== undefined),
    { expected: "exactly one of path, remote and jira, and machineId only with path" },
  ),
);
export type ProjectClue = typeof ProjectClue.Type;

const isFolderPath = Schema.is(ProjectLocation.fields.path);

export function locateProjects(
  { projects }: ProjectSnapshot,
  { path, machineId, remote, jira }: ProjectClue,
) {
  const holdsPath = (place: ProjectLocation) =>
    path !== undefined &&
    (machineId === undefined || place.machineId === machineId) &&
    isFolderPath(place.path) &&
    isWithin(path, place.path);

  return {
    matches: projects.flatMap(({ projectId, name, ...project }) => {
      const links = project.links.flatMap((link) => {
        const copies = link.key === remote ? link.copies : link.copies.filter(holdsPath);

        return link.key === remote || copies.length > 0 ? [{ ...link, copies }] : [];
      });

      const references = project.references.filter(
        ({ target }) =>
          (target._tag === "Folder" && holdsPath(target)) ||
          (target._tag === "JiraProject" && target.key === jira),
      );

      return links.length > 0 || references.length > 0
        ? [{ projectId, name, links, references }]
        : [];
    }),
  };
}
