import type { DirectoryGroup } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { Project, ProjectReference, ProjectSnapshot } from "@fleetfrog/protocol/projects";

export function visibleSpaces(value: string) {
  return value.startsWith('"') || value !== value.trim().replace(/\s+/gu, " ")
    ? JSON.stringify(value).replaceAll(" ", "\\u0020")
    : value;
}

export function projectName(snapshot: ProjectSnapshot | null, id: string) {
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

export function groupLabel(group: DirectoryGroup) {
  return group.name === "Ungrouped" ? "Ungrouped · group" : group.name;
}

export function referenceContext(item: ProjectReference) {
  return [
    item.resource && "Resource: " + visibleSpaces(item.resource),
    item.environment && "Environment: " + visibleSpaces(item.environment),
  ]
    .filter(Boolean)
    .join(" · ");
}
