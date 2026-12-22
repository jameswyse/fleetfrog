import { Schema } from "effect";

import { ProjectCommand, type ProjectSnapshot } from "@fleetfrog/protocol/projects";

const validKey = Schema.is(ProjectCommand.cases.Link.fields.key);

export function repositoriesWithoutProject({
  projects,
  repositories,
}: Pick<ProjectSnapshot, "projects" | "repositories">) {
  const taken = new Set(projects.flatMap(({ links }) => links.map((link) => link.key)));

  return repositories.filter(
    (repository) => !taken.has(repository.key) && validKey(repository.key),
  );
}
