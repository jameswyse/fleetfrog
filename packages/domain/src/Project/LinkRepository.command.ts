import * as Domain from "@alchemy.run/domain";

import { ProjectView } from "../ProjectView.middleware.ts";
import { Address } from "./Project.id.ts";
import { ProjectMissing } from "./ProjectMissing.rejection.ts";
import { ProjectNotVisible } from "./ProjectNotVisible.rejection.ts";
import { Repository } from "./SavedProject.ts";

const fields = { ...Address, link: Repository };
export class RepositoryLinked extends Domain.Event("RepositoryLinked", fields) {}
export class LinkRepository extends Domain.Command("LinkRepository", {
  middleware: [ProjectView],
  input: fields,
  events: [RepositoryLinked],
  rejects: [ProjectMissing, ProjectNotVisible],
}) {}
