import * as Domain from "@alchemy.run/domain";
import { Effect } from "effect";

import { ProjectDeleted } from "./DeleteProject.command.ts";
import { EraseProject } from "./EraseProject.rewrite.ts";
import { Project } from "./Project.aggregate.ts";

export class ProjectErasure extends Domain.Policy("ProjectErasure", {
  from: Project,
  on: [ProjectDeleted],
}) {}

export const ProjectErasureLive = ProjectErasure.toLayer(
  Effect.gen(function* () {
    const projects = yield* Project;

    return Effect.fn(function* ({ source, envelope }) {
      yield* projects
        .rewrite(source, new EraseProject(), { rewriteId: envelope.commandId })
        .pipe(Effect.orDie);
    });
  }),
);
