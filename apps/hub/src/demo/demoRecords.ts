import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { demoClientId } from "./demoClient.ts";
import { checkoutStepsPictured } from "./demoLibrary.ts";
import { DemoVisitor } from "./demoVisitor.ts";
import { uuidFrom } from "./demoWorld.ts";

const projectId = uuidFrom("project", "Lilypad");

interface EntryDetails {
  readonly explanation?: string | null;
  readonly about?: typeof checkoutStepsPictured | null;
}

function entry(
  kind: "decision" | "result",
  title: string,
  hoursAgo: number,
  { explanation = null, about = null }: EntryDetails = {},
) {
  const commandId = uuidFrom("command", title);
  const recordId = uuidFrom("record", title);

  return {
    kind,
    title,
    recordId,
    commandId,
    hoursAgo,
    explanation,
    about,
    step: {
      command: `fleetfrog-cli record --project-id ${projectId} --kind ${kind} --title "${title}"${explanation ? ` --explanation "${explanation}"` : ""}${about ? ` --library '${JSON.stringify(about)}'` : ""}`,
      output: [
        JSON.stringify({ projectId, commandId }),
        JSON.stringify({ projectId, commandId, recordId, status: "Recorded" }, null, 2),
      ].join("\n"),
    },
  };
}

const original = entry("decision", "Retry failed webhooks for three days", 96);

export const checkout = entry(
  "result",
  "The order summary stays visible through every checkout step",
  2.2,
  { about: checkoutStepsPictured },
);

const deliveryFirst = entry("decision", "Ask for the delivery date before payment", 2.1, {
  explanation: "People left when a late date appeared after they'd paid.",
  about: checkoutStepsPictured,
});

export const retries = entry("decision", "Stop retrying webhooks after 24 hours", 1.7, {
  explanation: "Let any request already in flight finish.",
});

export const resend = entry("result", "Failed deliveries can be resent from the dashboard", 1.4);

interface ProblemDetails {
  readonly title: string;
  readonly workaround?: string;
  readonly cost?: string;
  readonly hoursAgo: ReadonlyArray<number>;
  readonly closing?: { kind: "fixed" | "dismissed"; note: string | null; hoursAgo: number };
}

function problem({ title, workaround, cost, hoursAgo, closing }: ProblemDetails) {
  const problemId = uuidFrom("problem", title, "0");
  const shared = { title, series: problemId };

  const reports = hoursAgo.map((ago, index) => ({
    ...shared,
    kind: "problem",
    record_id: uuidFrom("problem", title, `${index}`),
    command_id: uuidFrom("problem command", title, `${index}`),
    replaces: index === 0 ? null : problemId,
    workaround: index === 0 ? (workaround ?? null) : null,
    cost: index === 0 ? (cost ?? null) : null,
    explanation: null,
    recorded_by: demoClientId,
    hoursAgo: ago,
  }));

  const end = closing && {
    ...shared,
    kind: closing.kind,
    record_id: uuidFrom("closing", title),
    command_id: uuidFrom("closing command", title),
    replaces: problemId,
    workaround: null,
    cost: null,
    explanation: closing.note,
    recorded_by: closing.note === null ? null : demoClientId,
    hoursAgo: closing.hoursAgo,
  };

  return [...reports, ...(end ? [end] : [])].toSorted((a, b) => b.hoursAgo - a.hoursAgo);
}

const staleSeed = {
  title: "pnpm seed fails until the database has finished starting",
  workaround: "Run pnpm db:wait first, then pnpm seed.",
  cost: "Two failed runs before the cause was clear",
};

const staleSeedId = uuidFrom("problem", staleSeed.title, "0");
const latestSeedReport = 4;

const staleSeedReport = {
  projectId,
  commandId: uuidFrom("problem command", staleSeed.title, `${latestSeedReport}`),
};

export const seedProblem = {
  step: {
    command: `fleetfrog-cli report-problem --project-id ${projectId} --problem ${staleSeedId}`,
    output: [
      JSON.stringify(staleSeedReport),
      JSON.stringify(
        {
          ...staleSeedReport,
          recordId: uuidFrom("problem", staleSeed.title, `${latestSeedReport}`),
          status: "Recorded",
        },
        null,
        2,
      ),
    ].join("\n"),
  },
};

const problems = [
  problem({ ...staleSeed, hoursAgo: [190, 121, 73, 26, 1.8] }),
  problem({
    title:
      "The end-to-end tests time out in a new worktree because the test runner waits for the API's port and not for its database migrations to finish",
    workaround:
      "`pnpm --filter api migrate && pnpm test:e2e --workers=1`, run from the worktree's root. The API opens its port before the tables exist, so the first requests fail and each test retries until it gives up. One worker also stops two suites from adding the same test customer, which times out in the same way and hides the real cause.",
    cost: "About 12 minutes a run, and three runs before the migrations were suspected",
    hoursAgo: [27, 3.5],
  }),
  problem({
    title: "The webhook delivery test fails when it runs beside the others",
    workaround: "Run that file again by itself. It passes alone.",
    cost: "A full test run repeated",
    hoursAgo: [142, 50, 5],
    closing: { kind: "fixed", note: "The test now starts its own queue.", hoursAgo: 48 },
  }),
  problem({
    title: "The API guide still names the old staging address",
    workaround: "Use the address in config/staging.json.",
    hoursAgo: [30],
  }),
  problem({
    title: "The staging shop sometimes shows yesterday's stock until someone reloads it",
    hoursAgo: [44],
  }),
  problem({
    title: "The first type check after a dependency upgrade reports missing types",
    workaround: "Run it a second time.",
    hoursAgo: [160, 98],
    closing: { kind: "dismissed", note: null, hoursAgo: 90 },
  }),
];

export const seedRecords = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { userId: owner } = yield* DemoVisitor;
  const now = yield* DateTime.now;

  for (const item of [original, checkout, deliveryFirst, retries, resend]) {
    const at = DateTime.formatIso(
      DateTime.subtract(now, { minutes: Math.round(item.hoursAgo * 60) }),
    );

    yield* sql`insert into project_records ${sql.insert({
      owner,
      project_id: projectId,
      record_id: item.recordId,
      command_id: item.commandId,
      kind: item.kind,
      title: item.title,
      explanation: item.explanation,
      library_item: item.about?.item ?? null,
      library_version: item.about?.version ?? null,
      recorded_at: at,
      recorded_by: demoClientId,
      confirmed_at: item === checkout ? at : null,
      replaces: item === retries ? original.recordId : null,
      series: item === retries ? original.recordId : item.recordId,
    })}`;
  }

  for (const { hoursAgo, ...row } of problems.flat()) {
    const at = DateTime.formatIso(DateTime.subtract(now, { minutes: Math.round(hoursAgo * 60) }));

    yield* sql`insert into project_records ${sql.insert({
      ...row,
      owner,
      project_id: projectId,
      recorded_at: at,
    })}`;
  }
});
