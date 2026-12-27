import { execFileSync, spawn } from "node:child_process";
import { Console } from "node:console";
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  mkdtempDisposableSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";

import { Effect, Schedule, Stream } from "effect";

import { encodePairingString } from "../../packages/protocol/src/pairing/pairingString.ts";
import { startPostgres } from "../database/startPostgres.ts";
import { withDashboard } from "../e2e/dashboard.ts";
import {
  agentBinary,
  inheritedEnvironment,
  runCommand,
  setUpOwner,
  stop,
} from "../e2e/environment.ts";
import { freePort } from "../e2e/freePort.ts";
import { claudeTurn, createSampleHome } from "./sampleHome.ts";

import type { ChildProcess } from "node:child_process";

if (process.platform !== "linux") {
  throw new Error("Measure the agent on Linux, which reports what each process reads and writes.");
}

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    checkouts: { type: "string", default: "100" },
    sessions: { type: "string", default: "5000" },
  },
});

const binary = path.resolve(positionals[0] ?? agentBinary);
const ticksPerSecond = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }));

const temporary = mkdtempDisposableSync(path.join(tmpdir(), "fleetfrog-performance-"));
const gitRunsInMemory = mkdtempDisposableSync("/dev/shm/fleetfrog-performance-");

process.once("exit", () => {
  temporary.remove();
  gitRunsInMemory.remove();
});

await using running = new AsyncDisposableStack();

const directory = temporary.path;
const home = path.join(directory, "home");
const gitRuns = gitRunsInMemory.path;
const programs = path.join(directory, "programs");
const agentLog = path.join(directory, "agent.log");
const hubLog = path.join(directory, "hub.log");

for (const folder of [home, programs]) {
  mkdirSync(folder);
}

symlinkSync(
  execFileSync("which", ["git"], { encoding: "utf8" }).trim(),
  path.join(programs, "git"),
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void running.disposeAsync().finally(() => process.exit(1));
  });
}

const sample = createSampleHome(home, {
  checkouts: Number(options.checkouts),
  sessions: Number(options.sessions),
});

const database = startPostgres();

process.once("exit", () => {
  database.close();
});

const dashboardPort = await freePort();
const agentPort = await freePort();
const url = `http://127.0.0.1:${dashboardPort}`;
const agentUrl = `ws://127.0.0.1:${agentPort}`;

const environment = inheritedEnvironment(
  {
    FLEETFROG_INSTANCE: "performance",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TRACE2_EVENT: gitRuns,
    PATH: programs,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local/share"),
    XDG_STATE_HOME: path.join(home, ".local/state"),
  },
  home,
);

const hubEnvironment = {
  ...environment,
  FLEETFROG_HOST: "127.0.0.1",
  FLEETFROG_AGENT_TLS: "none",
  FLEETFROG_CHECK_FOR_RELEASES: "false",
  FLEETFROG_DATA_DIR: path.join(directory, "hub"),
  FLEETFROG_DASHBOARD_PORT: String(dashboardPort),
  FLEETFROG_AGENT_PORT: String(agentPort),
  FLEETFROG_AGENT_URL: agentUrl,
  FLEETFROG_PROJECTS: "memory",
  FLEETFROG_DATABASE_URL: database.url,
};

function start(executable: string, args: string[], env: NodeJS.ProcessEnv, logPath: string) {
  const log = openSync(logPath, "a");
  const child = spawn(executable, args, { env, stdio: ["ignore", log, log] });

  closeSync(log);
  running.defer(() => stop(child));

  return child;
}

function hasStopped({ exitCode, signalCode }: ChildProcess) {
  return exitCode !== null || signalCode !== null;
}

function processId({ pid }: ChildProcess) {
  if (pid === undefined) {
    throw new Error("The agent did not start.");
  }

  return pid;
}

async function startHub() {
  const hub = start(
    process.execPath,
    ["--import", "./tools/e2e/testHubFetch.ts", "apps/hub/src/main.ts"],
    hubEnvironment,
    hubLog,
  );

  await Effect.runPromise(
    Effect.tryPromise({
      try: async () => {
        const { ok, status } = await fetch(`${url}/auth/session`);

        if (!ok) {
          throw new Error(`The hub answered ${status}.`);
        }
      },
      catch: (error) => `The hub did not start. ${String(error)}\n${readFileSync(hubLog, "utf8")}`,
    }).pipe(
      Effect.retry({
        schedule: Schedule.spaced("200 millis"),
        times: 300,
        while: () => !hasStopped(hub),
      }),
    ),
  );

  return hub;
}

function agentCounters(pid: number) {
  const statistics = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)?.split(" ") ?? [];

  const seconds = (from: number) =>
    statistics.slice(from, from + 2).reduce((sum, ticks) => sum + Number(ticks), 0) /
    ticksPerSecond;

  const files = readFileSync(`/proc/${pid}/io`, "utf8");
  const status = readFileSync(`/proc/${pid}/status`, "utf8");

  const socket = execFileSync("ss", ["-tniH", "state", "established", `dport = :${agentPort}`], {
    encoding: "utf8",
  });

  const number = (text: string, pattern: RegExp) => Number(pattern.exec(text)?.[1] ?? 0);

  return {
    at: performance.now() / 1_000,
    agent: seconds(11),
    git: seconds(13),
    read: number(files, /^rchar: (\d+)/m),
    written: number(files, /^write_bytes: (\d+)/m),
    wakeups: number(status, /^voluntary_ctxt_switches:\s+(\d+)/m),
    memory: number(status, /^VmRSS:\s+(\d+)/m) * 1_024,
    peak: number(status, /^VmHWM:\s+(\d+)/m) * 1_024,
    sent: number(socket, /bytes_sent:(\d+)/),
  };
}

const megabytes = (bytes: number) => Number((bytes / 1e6).toFixed(1));
const results: Record<string, Record<string, number>> = {};
const gitCommands: Record<string, Record<string, number>> = {};

function countGitCommands() {
  const counts: Record<string, number> = {};

  for (const run of readdirSync(gitRuns)) {
    const [, command = "unknown"] =
      /"event":"cmd_name".*?"name":"([^"]+)"/.exec(readFileSync(path.join(gitRuns, run), "utf8")) ??
      [];

    counts[command] = (counts[command] ?? 0) + 1;
  }

  return counts;
}

async function measure(phase: string, agent: ChildProcess, work: () => Promise<void>) {
  const pid = processId(agent);

  process.stdout.write(`Measuring ${phase}.\n`);

  for (const run of readdirSync(gitRuns)) {
    rmSync(path.join(gitRuns, run));
  }

  writeFileSync(`/proc/${pid}/clear_refs`, "5");
  const before = agentCounters(pid);

  await work();
  const after = agentCounters(pid);

  const commands = countGitCommands();

  gitCommands[phase] = commands;
  results[phase] = {
    seconds: Math.round(after.at - before.at),
    "agent CPU s": Number((after.agent - before.agent).toFixed(2)),
    "Git CPU s": Number((after.git - before.git).toFixed(2)),
    "Git runs": Object.values(commands).reduce((sum, runs) => sum + runs, 0),
    "read MB": megabytes(after.read - before.read),
    "written MB": megabytes(after.written - before.written),
    "sent MB": megabytes(after.sent - (after.sent < before.sent ? 0 : before.sent)),
    "wake-ups": after.wakeups - before.wakeups,
    "memory MB": megabytes(after.memory),
    "peak MB": megabytes(after.peak),
  };
}

async function untilQuiet(agent: ChildProcess) {
  const pid = processId(agent);
  let quietSeconds = 0;

  while (quietSeconds < 3) {
    const before = agentCounters(pid);

    await setTimeout(1_000);
    const after = agentCounters(pid);

    quietSeconds =
      after.agent + after.git - before.agent - before.git < 0.05 ? quietSeconds + 1 : 0;
  }
}

async function caughtUp(agent: ChildProcess, times: number) {
  const finished = () =>
    readFileSync(agentLog, "utf8").split("Session collection is up to date").length > times;

  while (!finished()) {
    if (hasStopped(agent)) {
      throw new Error(`The agent stopped:\n${readFileSync(agentLog, "utf8")}`);
    }

    await setTimeout(200);
  }

  await untilQuiet(agent);
}

const hub = await startHub();

const [setUpCode = ""] = execFileSync(
  process.execPath,
  ["apps/hub/src/command.ts", "set-up-code"],
  { env: hubEnvironment, encoding: "utf8" },
).split("\n", 1);

const cookie = await setUpOwner(url, setUpCode);

const invitation = await withDashboard(
  url,
  (client) =>
    Effect.gen(function* () {
      yield* client.UpdatePolling({ patch: { idleStatusSeconds: 30, watchingStatusSeconds: 30 } });

      const { code, certificateFingerprint } = yield* client.CreatePairingOffer({
        purpose: null,
        features: { repositories: true, sessions: true },
      });

      return encodePairingString({ agentUrl, code, certificateFingerprint });
    }),
  { cookie },
);

await runCommand(binary, ["agent", "pair", invitation], environment);

const startAgent = () => start(binary, ["agent", "run"], environment, agentLog);
const agent = startAgent();

await measure("first scan", agent, () => caughtUp(agent, 1));
await measure("idle", agent, () => setTimeout(60_000));
await measure("Fleet open", agent, async () => {
  const batches = await withDashboard(
    url,
    (client) =>
      client.WatchLiveReadings().pipe(
        Stream.filter(({ changed }) => changed.length > 0),
        Stream.interruptWhen(Effect.sleep("60 seconds")),
        Stream.runCount,
      ),
    { cookie, timeout: "70 seconds" },
  );

  process.stdout.write(`Live readings arrived in ${batches} batches.\n`);
});
await measure("search again", agent, async () => {
  await withDashboard(url, (client) => client.Refresh({ target: { _tag: "All" } }), { cookie });
  await untilQuiet(agent);
});
await setTimeout(15_000);
await measure("session being written", agent, async () => {
  const session = "00000002-0000-4000-8000-000000000001";
  const project = path.join(home, ".claude/projects/project-0");
  const file = path.join(project, `${session}.jsonl`);

  mkdirSync(project, { recursive: true });

  for (let turn = 0; turn < 30; turn += 1) {
    appendFileSync(file, claudeTurn(session, sample.folder, turn, 6_000));
    await setTimeout(1_000);
  }
});
await stop(agent);
const restarted = startAgent();

await measure("restart", restarted, () => caughtUp(restarted, 2));
await stop(hub);
await measure("hub away", restarted, () => setTimeout(30_000));
await startHub();
await measure("hub back", restarted, () => caughtUp(restarted, 3));

new Console(process.stdout).table(results);
new Console(process.stdout).table(gitCommands);
