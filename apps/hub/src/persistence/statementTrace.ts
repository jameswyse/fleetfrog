const tables = new Set([
  "users",
  "machines",
  "machine_groups",
  "shared_archives",
  "settings",
  "dashboard_sessions",
  "projects",
  "project_grants",
  "library_items",
  "library_versions",
  "client_saves",
  "checkouts",
  "hub_events",
  "history_sessions",
  "retained_history_sessions",
  "history_events",
  "history_activity",
  "history_threads",
  "history_thread_sends",
  "history_thread_evidence",
  "history_thread_messages",
  "history_replacements",
  "history_tool_calls",
  "history_usage",
  "history_parts",
  "history_responses",
  "library_changes",
  "library_change_steps",
  "library_folder_files",
  "library_stored_files",
  "insight_reports",
  "action_batches",
  "action_runs",
  "alerts",
  "approval_requests",
  "backup_runs",
  "folder_backups",
  "github_actions_usage",
  "machine_readings",
  "project_records",
  "oauth_tokens",
  "client_sign_ins",
]);

const verbs = new Set(["select", "insert", "update", "delete", "set", "lock", "with"]);

const operations = new Map([
  ["select pg_advisory_xact_lock(", "advisory lock"],
  ["select set_config(", "set_config"],
  ["with page as (", "session page"],
  ["with here as (", "adjacent Library items"],
  ["with saves as materialized (", "match saved records to calls"],
  ["with taken as (", "resume partial event"],
  ["with senders as materialized (", "match thread senders"],
  ["update history_sessions h set responded_at=sent.first_sent", "first response"],
  ["with unread as materialized (", "unread sessions"],
  ["with recent as materialized (", "recent calls"],
]);

export function statementName(query: string) {
  const prefix = query.slice(0, 2048).trimStart().toLowerCase();

  if (
    prefix.startsWith("with found as materialized (") &&
    prefix.includes("select i.id,v.save_id")
  ) {
    return "SQL Library page";
  }

  if (/^with page as \(\s+select \* from \(/.test(prefix)) {
    return "SQL search hits";
  }

  for (const [start, operation] of operations) {
    if (prefix.startsWith(start)) {
      return `SQL ${operation}`;
    }
  }

  const verb = /^\w+/.exec(prefix)?.[0];

  if (!verb || !verbs.has(verb)) {
    return "SQL statement";
  }

  const operation = verb.toUpperCase();

  for (const [, table] of prefix.matchAll(/\b(?:from|join|update|into|table)\s+"?(\w+)/g)) {
    if (table && tables.has(table)) {
      return `SQL ${operation} ${table}`;
    }
  }

  return `SQL ${operation}`;
}
