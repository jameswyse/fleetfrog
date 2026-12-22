import { Effect, Option, Predicate, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { parse } from "shell-quote";

import { RecordReceipt } from "@fleetfrog/protocol/projects";

import { checkHistoryAccess } from "./manageHistory.ts";
import { readableBy } from "./visibleHistory.ts";

import type { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import type { Event } from "@fleetfrog/protocol/domain/history";

const decodeReceipt = Schema.decodeUnknownOption(Schema.fromJsonString(RecordReceipt), {
  onExcessProperty: "error",
});

export function recordedIds(event: Event) {
  if (event.kind !== "result" || !event.body.includes('"Recorded"')) {
    return null;
  }

  const ids = [];

  for (const [json] of event.body.matchAll(/^\{[^{}]{1,1024}\}$/gmu)) {
    const receipt = decodeReceipt(json);

    if (Option.isSome(receipt) && receipt.value.status === "Recorded") {
      ids.push(receipt.value.recordId);
    }
  }

  return ids.length ? ids : null;
}

const decodeCall = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      projectId: RecordReceipt.fields.projectId,
      commandId: RecordReceipt.fields.commandId,
    }),
  ),
);

const decodeShell = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ cmd: Schema.String }),
      Schema.Struct({ command: Schema.Union([Schema.String, Schema.Array(Schema.String)]) }),
    ]),
  ),
);

function invokesRecord(words: readonly string[]) {
  let start = 0;

  while (/^\w+=/u.test(words[start] ?? "")) {
    start++;
  }

  if (words[start] === "node") {
    start++;
  }

  if (words[start] === "pnpm" && words[start + 1] === "exec") {
    start += 2;
  }

  const executable = words[start]?.split("/").at(-1);
  const flags = words.slice(start + 2).map((word) => word.split("=", 1)[0]);

  return (
    executable !== undefined &&
    /^(?:fleetfrog-cli(?:\.mjs)?|\$\w+)$/u.test(executable) &&
    words[start + 1] === "record" &&
    ["--project-id", "--kind", "--title"].every((flag) => flags.includes(flag)) &&
    !flags.includes("--help") &&
    !flags.includes("-h")
  );
}

function invokesRecordOnLine(line: string) {
  const words: string[] = [];

  for (const token of parse(line, (key) => "$" + key)) {
    if (Predicate.isString(token)) {
      words.push(token);
    } else if ("op" in token && [";", "&&", "||", "|", "|&", "&", "(", ")"].includes(token.op)) {
      if (invokesRecord(words)) {
        return true;
      }

      words.length = 0;
    }
  }

  return invokesRecord(words);
}

const invokesCli = Option.liftThrowable((command: string) =>
  command.replaceAll("\\\n", "").split("\n").some(invokesRecordOnLine),
);

export function recordCall(event: Event) {
  if (event.kind !== "call") {
    return null;
  }

  if (/(^|__|[.])record$/u.test(event.name)) {
    const input = decodeCall(event.body);

    if (Option.isNone(input)) {
      return null;
    }

    const { projectId, commandId } = input.value;

    return JSON.stringify({ projectId, commandId });
  }

  if (
    !["Bash", "exec_command", "shell", "shell_command"].includes(event.name) ||
    !event.body.includes("record")
  ) {
    return null;
  }

  const input = decodeShell(event.body);

  if (Option.isNone(input)) {
    return null;
  }

  const command = "cmd" in input.value ? input.value.cmd : input.value.command;
  const script = Predicate.isString(command) ? command : command.at(-1);

  return script && Option.contains(invokesCli(script), true) ? "cli" : null;
}

export const recordSource = Effect.fnUntraced(function* (caller: CurrentCaller["Service"]) {
  const sql = yield* SqlClient.SqlClient;

  const projects = yield* caller.history.pipe(
    Effect.tap(() => checkHistoryAccess()),
    Effect.catchTag("Denied", () => Effect.succeed(null)),
  );

  if (!projects) {
    return sql`null`;
  }

  const visible = readableBy(sql, { owner: caller.owner, projects }, "s");

  const ids = sql`('{"projectId":"'||r.project_id||'","commandId":"'||r.command_id::text||'"}')`;

  return sql`(select json_build_object('session',s.session,'title',s.title,'tool',s.tool,'machine',s.machine)
    from retained_history_sessions s
    where ${visible} and s.session=(
      select case when count(*)=1 then (array_agg(e.session))[1] end
      from history_events e join history_sessions h using(owner,session)
      where e.owner=r.owner and e.record_ids @> array[r.record_id] and e.ordinal<h.events
        and (h.fork_seen_at is null or r.recorded_at>h.fork_seen_at)
        and (select count(*)=2 and bool_or(c.kind='call' and c.ordinal<e.ordinal and
          (c.record_call=${ids} or (c.record_call='cli' and strpos(e.body,${ids})>0))) from history_events c where c.owner=e.owner and c.session=e.session
          and c.kind in ('call','result') and c.ordinal<h.events
          and c.details::json->>'call'=e.details::json->>'call')
    ))`;
});
