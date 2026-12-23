import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";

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

export const retries = entry("decision", "Stop retrying webhooks after 24 hours", 1.7, {
  explanation: "Let any request already in flight finish.",
});

export const resend = entry("result", "Failed deliveries can be resent from the dashboard", 1.4);

export const seedRecords = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { userId: owner } = yield* DemoVisitor;
  const now = yield* DateTime.now;

  for (const item of [original, checkout, retries, resend]) {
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
      recorded_by: uuidFrom("demo client"),
      confirmed_at: item === checkout ? at : null,
      replaces: item === retries ? original.recordId : null,
      series: item === retries ? original.recordId : item.recordId,
    })}`;
  }
});
