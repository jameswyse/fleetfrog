import { code, listRow, scrollingList } from "./scrollingList.ts";

import type { Html } from "effect/ui/html";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";

type SkillChanges = Extract<ApprovalFindings, { _tag: "PublishSkills" }>;

const describeChange = ({ before, after }: SkillChanges["changes"][number]) =>
  before === null ? "Added" : after === null ? "Removed" : "Edited";

export const skillChanges = <M>(h: Html.H<M>, { changes }: SkillChanges, revision: string) => [
  scrollingList(h, "Changes to publish", revision, [
    h.ul.children(
      changes.map((change) =>
        listRow(h, {
          name: h.span.attr("translate", "no").class(code).children(change.name),
          note: describeChange(change),
        }).key(change.name),
      ),
    ),
  ]),
];
