import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { senderName } from "./promptSender.ts";

const session = SessionId.make("a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c0a01");

test("a prompt is named after who sent it, as closely as FleetFrog knows", () => {
  assert.equal(senderName({ fromAgent: false }, "codex"), "You");
  assert.equal(senderName({ fromAgent: true }, "codex"), "From Codex");

  assert.equal(
    senderName({ fromAgent: true, sender: { kind: "app", app: "T3 Code" } }, "codex"),
    "From T3 Code",
  );

  assert.equal(
    senderName(
      { fromAgent: true, sender: { kind: "agent", app: "T3 Code", session: null } },
      "codex",
    ),
    "From an agent in T3 Code",
  );

  assert.equal(
    senderName(
      {
        fromAgent: true,
        sender: {
          kind: "agent",
          app: "T3 Code",
          session: { session, title: "Check the stock", tool: "claude-code" },
        },
      },
      "codex",
    ),
    "From Claude Code",
  );
});
