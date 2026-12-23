import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { copyText } from "#/ui/copyText.ts";

import { panel } from "./accessStyles.ts";

const instructions = `## FleetFrog

FleetFrog keeps my projects, my agents' earlier sessions and the files they finished, from all my machines. Use its MCP tools or \`fleetfrog-cli\`, and read its \`guide\` the first time you do any of these:

- Before you start work on a project, read its decisions, results and open problems.
- When I mention earlier work, or a choice has no visible reason, search earlier sessions.
- Record a decision or result that the next agent would otherwise get wrong.
- Save a finished file I may want again to the Library.
- Report a problem you had to work around.

Other people may not have FleetFrog, so leave it out of a project's repository unless I ask.
`;

const Message = UiSchema.TaggedEnum({
  RequestedCopy: {},
  FinishedCopy: { success: Schema.Boolean },
});

const copyInstructions = Command.make("Clients/copyInstructions", { args: {} }, () =>
  Effect.map(copyText(instructions), (success) => Message.FinishedCopy({ success })),
);

export const AgentInstructions = Html.component({
  name: "AgentInstructions",
  model: Schema.Struct({ copied: Schema.NullOr(Schema.Boolean) }),
  message: Message,
}).make({
  init: () => ({ copied: null }),
  update: {
    RequestedCopy: ($) => $.evolve({ copied: null }).run(copyInstructions.make({})),
    FinishedCopy: ($, { success }) => $.evolve({ copied: success }),
  },
  view: (h, { copied }) => {
    const clipboard = globalThis.isSecureContext && "clipboard" in navigator;

    const path = (text: string) =>
      h.code.attrs({ dir: "ltr", translate: "no" }).class("font-mono text-xs").children(text);

    return h.section
      .class(panel)
      .children(
        h.h2.class("text-base font-semibold").children("Agent instructions"),
        h.p
          .class("mt-1 max-w-prose text-ink-muted")
          .children(
            "Tell your agents when to use FleetFrog. Paste this into your own global instructions, such as ",
            path("~/.claude/CLAUDE.md"),
            " or ",
            path("~/.codex/AGENTS.md"),
            ", and delete any lines you don’t want. Keep it out of a project’s repository, because other people may not have FleetFrog.",
          ),
        h.pre
          .attrs({ dir: "ltr", translate: "no" })
          .class(
            "mt-3 rounded-md border border-line bg-canvas p-3 font-mono text-xs whitespace-pre-wrap select-all",
          )
          .children(instructions),
        h.div
          .class("mt-3 flex flex-wrap items-center gap-3")
          .children(
            clipboard
              ? Button(h, { tone: "secondary", onPress: Message.RequestedCopy() }).children(
                  "Copy instructions",
                )
              : h.p.class("text-ink-muted").children("Select the text to copy it."),
            h.p
              .attr("role", "status")
              .children(
                copied === true && "Copied",
                copied === false && "Couldn’t copy. Select the text and copy it yourself.",
              ),
          ),
      );
  },
});
