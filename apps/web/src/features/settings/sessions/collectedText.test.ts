import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { collectedText } from "./collectedText.ts";

const studio = MachineId.make("aaaaaaaa-0000-4000-8000-000000000000");
const project = "f036d74d-b741-4c46-a7ea-cf941322049a";

const counts = {
  held: [
    {
      project,
      machine: studio,
      tool: "codex",
      sessions: 1200,
      startedAt: "2026-02-14T22:00:00.000Z",
      activeAt: "2026-09-02T22:00:00.000Z",
    },
    {
      project: null,
      machine: studio,
      tool: "codex",
      sessions: 4,
      startedAt: "2026-05-01T22:00:00.000Z",
      activeAt: "2026-09-20T22:00:00.000Z",
    },
    {
      project,
      machine: "another",
      tool: "codex",
      sessions: 9,
      startedAt: "2025-01-01T22:00:00.000Z",
      activeAt: "2026-12-01T22:00:00.000Z",
    },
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

test("a machine's sessions from every project are counted, from the first to the latest day", () => {
  const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

  assert.deepEqual(collectedText(counts, codex), {
    sessions: `${new Intl.NumberFormat().format(1204)} collected`,
    days: day.formatRange(new Date("2026-02-14T22:00:00Z"), new Date("2026-09-20T22:00:00Z")),
  });
});

test("an agent whose sessions were all deleted or held elsewhere counts none", () => {
  assert.deepEqual(collectedText(counts, claude), { sessions: "0 collected", days: null });
});

test("nothing is counted before the machine has looked for sessions", () => {
  assert.equal(collectedText({ ...counts, reported: [] }, claude), null);
  assert.equal(collectedText(null, codex), null);
});
