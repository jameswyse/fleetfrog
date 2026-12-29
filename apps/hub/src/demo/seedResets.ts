import { randomUUID } from "node:crypto";

import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { DemoVisitor } from "./demoVisitor.ts";

const week = 7 * 24 * 60;

const resets = [
  { tool: "codex", daysAgo: 4.1, hoursEarly: 74, limits: { "": 81, "Code review": 22 } },
  { tool: "claude-code", daysAgo: 3.9, limits: { "": 63, Fable: 88, Sonnet: 17 } },
  { tool: "grok-build", daysAgo: 6.6, limits: { "": 71 } },
  { tool: "codex", daysAgo: 8.1, limits: { "": 100, "Code review": 35 }, spentSaved: true },
  { tool: "claude-code", daysAgo: 10.9, limits: { "": 92, Fable: 100, Sonnet: 40 } },
  { tool: "grok-build", daysAgo: 13.6, limits: { "": 48 } },
  { tool: "codex", daysAgo: 14.4, limits: { "": 58, "Code review": 9 } },
  { tool: "claude-code", daysAgo: 16.2, hoursEarly: 41, limits: { "": 77, Fable: 69, Sonnet: 12 } },
  { tool: "codex", daysAgo: 21.4, limits: { "": 66 } },
];

export const seedResets = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { userId: owner } = yield* DemoVisitor;
  const now = yield* DateTime.now;

  for (const { tool, daysAgo, hoursEarly = 0, spentSaved = false, limits } of resets) {
    const noticedAt = DateTime.subtract(now, { minutes: Math.round(daysAgo * 24 * 60) });

    for (const [name, usedPercent] of Object.entries(limits)) {
      yield* sql`insert into limit_resets ${sql.insert({
        id: randomUUID(),
        owner,
        tool,
        account: `demo-${tool}`,
        name: name || null,
        minutes: week,
        used_percent: usedPercent,
        kind: spentSaved ? "saved" : hoursEarly > 0 ? "early" : "scheduled",
        due_at: DateTime.formatIso(
          DateTime.add(noticedAt, { hours: spentSaved ? 60 : hoursEarly }),
        ),
        last_read_at: DateTime.formatIso(DateTime.subtract(noticedAt, { minutes: 10 })),
        noticed_at: DateTime.formatIso(noticedAt),
      })}`;
    }
  }
});
