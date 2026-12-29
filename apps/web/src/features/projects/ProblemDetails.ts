import { withInlineCode } from "../markdown/withInlineCode.ts";

import type { Html } from "effect/ui/html";

import type { ProjectProblem } from "@fleetfrog/protocol/projects";

export function ProblemDetails<M>(
  h: Html.H<M>,
  { description, workaround }: Pick<ProjectProblem, "description" | "workaround">,
) {
  return [
    description &&
      h.p
        .attr("dir", "auto")
        .class("mt-1 max-w-[95ch] whitespace-pre-line")
        .children(withInlineCode(h, description)),
    workaround &&
      h.p
        .attr("dir", "auto")
        .class("mt-1 max-w-[95ch] whitespace-pre-line text-ink-muted")
        .children(
          description
            ? h.span.class("block font-medium text-ink").children("Workaround")
            : "Workaround: ",
          withInlineCode(h, workaround),
        ),
  ];
}
