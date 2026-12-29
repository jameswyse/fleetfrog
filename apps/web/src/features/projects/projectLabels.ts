import { repositoryTarget } from "./destinations.ts";

import type {
  Project,
  ProjectLink,
  ProjectReference,
  ProjectSnapshot,
} from "@fleetfrog/protocol/projects";

export const asDisplayed = (text: string) => text.trim().replace(/\s+/gu, " ");

export function visibleSpaces(value: string) {
  return value.startsWith('"') || value !== asDisplayed(value)
    ? JSON.stringify(value).replaceAll(" ", "\\u0020")
    : value;
}

const unknownProject = "Unknown project";

export function projectName({ projects }: ProjectSnapshot, id: string) {
  const project = projects.find((p) => p.projectId === id);

  if (!project) {
    return unknownProject;
  }

  const prefix = id.slice(0, 8);
  const ambiguous = projects.some((p) => p.projectId !== id && p.projectId.startsWith(prefix));

  return `${project.name} · ${ambiguous ? id : prefix}`;
}

export function projectTitle(snapshot: ProjectSnapshot, { projectId, name }: Project) {
  const displayed = asDisplayed(name);

  return snapshot.projects.some(
    (other) => other.projectId !== projectId && asDisplayed(other.name) === displayed,
  )
    ? projectName(snapshot, projectId)
    : name;
}

export function projectTitleById(snapshot: ProjectSnapshot | null, id: string) {
  const project = snapshot?.projects.find(({ projectId }) => projectId === id);

  return snapshot && project ? projectTitle(snapshot, project) : unknownProject;
}

export function repositoryTitle({ title, key, copies }: ProjectLink) {
  return (
    title ||
    repositoryTarget(key)?.path.split("/").at(-1) ||
    copies[0]?.path.split("/").at(-1) ||
    "Local repository"
  );
}

export function referenceContext(item: ProjectReference) {
  return [
    item.resource && "Resource: " + visibleSpaces(item.resource),
    item.environment && "Environment: " + visibleSpaces(item.environment),
  ]
    .filter(Boolean)
    .join(" · ");
}
