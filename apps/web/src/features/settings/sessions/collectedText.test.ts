import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { collectedText } from "./collectedText.ts";

const studio = MachineId.make("aaaaaaaa-0000-4000-8000-000000000000");
const project = "f036d74d-b741-4c46-a7ea-cf941322049a";

const counts = {
  held: [
    { project, machine: studio, tool: "codex", sessions: 1200 },
    { project: null, machine: studio, tool: "codex", sessions: 4 },
    { project, machine: "another", tool: "codex", sessions: 9 },
  ],
  reported: [
    {
      machine: studio,
      counts: [
        { tool: "codex", found: 1310, collected: 1204 },
        { tool: "claude-code", found: 0, collected: 0 },
      ],
    },
  ],
} as const;

const codex = { machine: studio, tool: "codex", enabled: true } as const;

test("a machine's count adds up its projects and says what is missing while collection is on", () => {
  assert.equal(collectedText(counts, codex), "1,204 collected, 106 not collected");
  assert.equal(collectedText(counts, { ...codex, enabled: false }), "1,204 collected");
});

test("an agent without sessions says so only once the machine has looked", () => {
  const claude = { ...codex, tool: "claude-code" } as const;
  assert.equal(collectedText(counts, claude), "None found");
  assert.equal(collectedText({ ...counts, reported: [] }, claude), null);
  assert.equal(collectedText(null, codex), null);
});
