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
        { tool: "claude-code", found: 3, collected: 3 },
      ],
    },
  ],
} as const;

const codex = { machine: studio, tool: "codex" } as const;
const claude = { machine: studio, tool: "claude-code" } as const;

test("a machine's count adds up the sessions the hub holds from it in every project", () => {
  assert.equal(collectedText(counts, codex), `${new Intl.NumberFormat().format(1204)} collected`);
});

test("an agent whose sessions were all deleted or held elsewhere counts none", () => {
  assert.equal(collectedText(counts, claude), "0 collected");
});

test("nothing is counted before the machine has looked for sessions", () => {
  assert.equal(collectedText({ ...counts, reported: [] }, claude), null);
  assert.equal(collectedText(null, codex), null);
});
