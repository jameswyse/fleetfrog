import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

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
