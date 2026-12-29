import { SecureRandom } from "effect/crypto";

import { ProjectLabel, projectIcon } from "#/ui/ProjectLabel.ts";

import { cancelButton } from "./cancelButton.ts";
import { locked, Message, Submission, type Model, type Snapshot } from "./directoryModel.ts";
import { projectName } from "./projectLabels.ts";

import type { Html } from "effect/ui/html";

import type { ProjectReceipt } from "@fleetfrog/protocol/projects";

export function projectDeletion(
  h: Html.H<Message>,
  model: Model,
  snapshot: Snapshot,
  { projectId, revision }: Pick<ProjectReceipt, "projectId" | "revision">,
) {
  const blocked = locked(model);
  const project = snapshot.projects.find((p) => p.projectId === projectId);

  const changed = !blocked && (project?.revision !== revision || model.edit._tag === "Conflict");

  return h.div.class("space-y-4").children(
    h.p.class("font-medium wrap-anywhere").children(
      ProjectLabel(h, projectId, {
        name: projectName(snapshot, projectId),
        icon: projectIcon(snapshot, projectId),
      }),
    ),
    changed
      ? h.p
          .attr("role", "alert")
          .children(
            "This project changed or was deleted. Cancel and review the latest project list.",
          )
      : h.p
          .class("leading-relaxed")
          .children(
            "This deletes the project, its records, problems and links. You can't undo it. Files, sessions and external services stay intact. Library items stay, but lose their project and folder.",
          ),
    h.div.class("flex flex-wrap items-center justify-end gap-3 pt-1").children(
      cancelButton(h, { blocked, cancelled: Message.Cancelled() }),
      !changed &&
        h.button
          .class(
            "min-h-9 max-md:min-h-11 rounded-md bg-danger px-3 font-medium text-surface disabled:opacity-60",
          )
          .disabled(blocked)
          .on("click", () =>
            Message.Submitted({
              submission: Submission.Project({
                command: {
                  _tag: "Delete",
                  projectId,
                  revision,
                  commandId: SecureRandom.uuidV4Unsafe(),
                },
              }),
            }),
          )
          .children("Delete project"),
    ),
  );
}
