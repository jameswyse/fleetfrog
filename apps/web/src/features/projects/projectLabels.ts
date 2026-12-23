import { repositoryTarget } from "./destinations.ts";

import type {
  Project,
  ProjectLink,
  ProjectReference,
  ProjectSnapshot,
} from "@fleetfrog/protocol/projects";

export function visibleSpaces(value: string) {
  return value.startsWith('"') || value !== value.trim().replace(/\s+/gu, " ")
    ? JSON.stringify(value).replaceAll(" ", "\\u0020")
    : value;
}

export function projectName(snapshot: ProjectSnapshot | null, id: string | null) {
  if (id === null) {
    return "No project";
  }

  const projects = snapshot?.projects ?? [];
  const project = projects.find((p) => p.projectId === id);

  if (!project) {
    return id;
  }

  const prefix = id.slice(0, 8);
  const ambiguous = projects.some((p) => p.projectId !== id && p.projectId.startsWith(prefix));

  return `${project.name} · ${ambiguous ? id : prefix}`;
}

export function projectTitle(snapshot: ProjectSnapshot, { projectId, name }: Project) {
  return snapshot.projects.some((other) => other.name === name && other.projectId !== projectId)
    ? projectName(snapshot, projectId)
    : name;
}

export function projectTitleById(snapshot: ProjectSnapshot | null, id: string) {
  const project = snapshot?.projects.find(({ projectId }) => projectId === id);

  return snapshot && project ? projectTitle(snapshot, project) : id;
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
