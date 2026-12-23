import { Redacted } from "effect";

import { canCopy } from "#/ui/copyText.ts";
import { SettingsRow } from "#/ui/SettingsSection.ts";

import { CopyButton } from "./CopyButton.ts";

import type { Html } from "effect/ui/html";

const instructions = `## FleetFrog

FleetFrog keeps my projects, my agents' earlier sessions and the files they finished, from all my machines. Use its MCP tools or \`fleetfrog-cli\`, and read its \`guide\` the first time you do any of these:

- Before you start work on a project, read its decisions, results and open problems.
- When I mention earlier work, or a choice has no visible reason, search earlier sessions.
- Record a decision or result that the next agent would otherwise get wrong.
- Save a finished file I may want again to the Library.
- Report a problem you had to work around.

Other people may not have FleetFrog, so leave it out of a project's repository unless I ask.
`;

export function agentInstructions<M>(h: Html.H<M>) {
  const path = (text: string) =>
    h.code.attrs({ dir: "ltr", translate: "no" }).class("font-mono text-xs").children(text);

  return SettingsRow(h, {
    title: "Agent instructions",
    description: h.span.children(
      "Tell your agents when to use FleetFrog. Paste these into your global instructions, such as ",
      path("~/.claude/CLAUDE.md"),
      " or ",
      path("~/.codex/AGENTS.md"),
      ".",
    ),
    control: CopyButton(h, {
      key: "copy-instructions",
      props: {
        text: Redacted.make(instructions),
        label: "Copy instructions",
        tone: "secondary",
        align: "end",
        whenRefused: "Couldn’t copy. Show the instructions and copy them yourself.",
      },
    }),
    children: [
      h.details.children(
        h.summary
          .class("w-fit cursor-pointer text-sm text-ink-muted hover:text-ink")
          .children(canCopy() ? "Show instructions" : "Show instructions to copy"),
        h.pre
          .attrs({ dir: "ltr", translate: "no" })
          .class(
            "mt-3 rounded-md border border-line bg-canvas p-3 font-mono text-xs whitespace-pre-wrap select-all",
          )
          .children(instructions),
      ),
    ],
  });
}
