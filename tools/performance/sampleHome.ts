import { copyFileSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { git } from "../e2e/repositories.ts";

const words = ["orchard", "mango", "lemon", "ladder", "basket", "harvest", "branch", "valley"];
const start = Date.parse("2026-12-01T00:00:00Z");

function prose(seed: number, bytes: number) {
  let text = "";

  for (let index = seed; text.length < bytes; index += 7) {
    text += `${words[index % words.length]} ${index} `;
  }

  return text;
}

export function claudeTurn(session: string, folder: string, turn: number, bytes: number) {
  const shared = { sessionId: session, cwd: folder, isSidechain: false };
  const at = (second: number) => new Date(start + turn * 60_000 + second * 1_000).toISOString();
  const call = `tool_${turn}`;

  const rows = [
    {
      ...shared,
      type: "user",
      timestamp: at(0),
      message: { role: "user", content: prose(turn, 200) },
    },
    {
      ...shared,
      type: "assistant",
      timestamp: at(1),
      requestId: `req_${turn}`,
      message: {
        id: `msg_${session}_${turn}`,
        role: "assistant",
        model: "claude-opus-5-6",
        content: [
          { type: "text", text: prose(turn + 1, 300) },
          { type: "tool_use", id: call, name: "Read", input: { file_path: `${folder}/a.txt` } },
        ],
        usage: { input_tokens: 10, cache_read_input_tokens: 900, output_tokens: 80 },
      },
    },
    {
      ...shared,
      type: "user",
      timestamp: at(2),
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: call, content: prose(turn, bytes) }],
      },
    },
  ];

  return rows.map((row) => `${JSON.stringify(row)}\n`).join("");
}

function writeClaudeSession(home: string, folder: string, index: number) {
  const session = `00000001-0000-4000-8000-${String(index).padStart(12, "0")}`;
  const project = path.join(home, ".claude/projects", `project-${index % 170}`);

  mkdirSync(project, { recursive: true });
  writeFileSync(
    path.join(project, `${session}.jsonl`),
    [0, 1, 2].map((turn) => claudeTurn(session, folder, turn, 1_500)).join(""),
  );
}

function writeGrokSession(home: string, folder: string, index: number) {
  const id = `agent-00000004-0000-4000-8000-${String(index).padStart(12, "0")}`;
  const project = path.join(home, ".cursor/projects", `project-${index}`);
  const transcripts = path.join(project, "agent-transcripts", id);
  const store = path.join(project, "sdk-agent-store/store");
  const staged = path.join(home, `staged-${index}.db`);
  const at = new Date(start).toISOString();

  const line = (role: string, text: string) =>
    `${JSON.stringify({ role, message: { content: [{ type: "text", text }] } })}\n`;

  const transcript = line("user", "Count the lemons.") + line("assistant", prose(index, 2_000));

  mkdirSync(path.join(transcripts, "subagents"), { recursive: true });
  mkdirSync(store, { recursive: true });
  writeFileSync(path.join(transcripts, `${id}.jsonl`), transcript);

  for (let helper = 0; helper < 6; helper += 1) {
    writeFileSync(path.join(transcripts, "subagents", `helper-${helper}.jsonl`), transcript);
  }

  using database = new DatabaseSync(staged);

  database.exec(`
    pragma journal_mode=wal;
    pragma wal_autocheckpoint=0;
    create table agents(agent_id text primary key, name text, workspace_ref text, created_at text, updated_at text);
    create table runs(agent_id text, run_id text primary key, turn_number integer, model text, started_at text, finished_at text, usage_json text, result text);
    create table run_events(run_id text, seq integer, payload_json text, created_at text);
  `);
  database
    .prepare("insert into agents values (?, 'Lemon harvest', ?, ?, ?)")
    .run(id, folder, at, at);
  database
    .prepare("insert into runs values (?, ?, 1, 'grok-4.7', ?, ?, null, ?)")
    .run(id, `run-${id}`, at, at, prose(index, 2_000));
  database
    .prepare(
      `with recursive event(seq) as (select 1 union all select seq + 1 from event where seq < 350)
        insert into run_events select ?, seq, ?, ? from event`,
    )
    .run(`run-${id}`, prose(index, 4_000), at);

  const finishedAt = new Date(start);

  for (const suffix of ["", "-wal"]) {
    const copy = path.join(store, `index.db${suffix}`);

    copyFileSync(`${staged}${suffix}`, copy);
    utimesSync(copy, finishedAt, finishedAt);
  }
}

function createRepository(projects: string, index: number) {
  const repository = path.join(projects, `repository-${index}`);
  const source = path.join(repository, "src");

  mkdirSync(source, { recursive: true });

  for (let file = 0; file < 250; file += 1) {
    writeFileSync(path.join(source, `${file}.txt`), prose(file, 400));
  }

  git(repository, "init", "--quiet", "--initial-branch=main");
  git(repository, "config", "user.name", "Sample");
  git(repository, "config", "user.email", "sample@example.test");
  git(repository, "add", ".");
  git(repository, "commit", "--quiet", "--message=First harvest");
  git(repository, "remote", "add", "origin", `https://example.test/repository-${index}.git`);
  git(repository, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(repository, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");

  for (let branch = 0; branch < 6; branch += 1) {
    git(repository, "branch", `topic-${branch}`);
  }

  return repository;
}

function addWorktree(repository: string, name: string, head: "branch" | "detached") {
  const folder = path.join(path.dirname(repository), "worktrees", name);
  const checkedOut = head === "branch" ? ["-b", name] : ["--detach"];

  git(repository, "worktree", "add", "--quiet", ...checkedOut, folder);
  git(folder, "commit", "--quiet", "--allow-empty", `--message=Work on ${name}`);
}

function addStash(repository: string) {
  writeFileSync(path.join(repository, "src/0.txt"), prose(1, 400));
  git(repository, "stash", "push", "--quiet");
}

export interface SampleSize {
  readonly checkouts: number;
  readonly sessions: number;
}

export function createSampleHome(home: string, { checkouts, sessions }: SampleSize) {
  const projects = path.join(home, "Projects");
  const clones = Math.ceil(checkouts * 0.3);
  const clonesWithWorktrees = Math.ceil(clones / 3);

  const repositories = Array.from({ length: clones }, (_, index) =>
    createRepository(projects, index),
  );

  for (let tree = 0; tree < checkouts - clones; tree += 1) {
    const index = tree % clonesWithWorktrees;
    const repository = repositories[index];

    if (repository !== undefined) {
      addWorktree(repository, `work-${index}-${tree}`, tree % 4 === 0 ? "detached" : "branch");
    }
  }

  for (const repository of repositories.slice(0, Math.ceil(clonesWithWorktrees / 3))) {
    addStash(repository);
  }

  const [folder = projects] = repositories;

  for (let index = 0; index < sessions; index += 1) {
    writeClaudeSession(home, folder, index);
  }

  for (let index = 0; index < Math.round(sessions * 0.022); index += 1) {
    writeGrokSession(home, folder, index);
  }

  return { folder };
}
