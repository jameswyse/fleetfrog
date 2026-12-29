import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  appendFileSync,
  closeSync,
  constants,
  copyFileSync,
  mkdirSync,
  mkdtempDisposableSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { setImmediate, setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Effect, Schema, Stream } from "effect";

import { fleetsFrom } from "../../packages/protocol/src/domain/fleetChange.ts";
import { MachineId } from "../../packages/protocol/src/domain/machine.ts";
import { encodePairingString } from "../../packages/protocol/src/pairing/pairingString.ts";
import { localDockerArgs } from "../database/localDockerArgs.ts";
import { startPostgres } from "../database/startPostgres.ts";
import { withDashboard } from "./dashboard.ts";
import { createFleetDirectory, fleetDirectory, fleetReportDirectory } from "./fleetDirectory.ts";
import { freePort } from "./freePort.ts";
import { startGitRemote } from "./gitRemote.ts";
import { createRepositories, fixturePaths, git } from "./repositories.ts";

import type { ChildProcess } from "node:child_process";

const repository = fileURLToPath(new URL("../../", import.meta.url));
export const agentBinary = path.join(repository, "apps/agent/dist/fleetfrog");

export async function stop(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  const exited = once(child, "exit");

  child.kill("SIGTERM");
  const deadline = setTimeout(5_000, "timeout", { ref: false });

  if ((await Promise.race([exited, deadline])) === "timeout") {
    child.kill("SIGKILL");
    await exited;
  }
}

export function inheritedEnvironment(
  overrides: Readonly<Record<string, string>>,
  directory = fleetDirectory(),
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(process.env)) {
    if (
      !/^(FLEETFROG|GIT|GH|GITHUB|CODEX|CLAUDE|DSH|PI|OPENCODE|KIMI|ZCODE|T3|T3CODE)_/.test(key)
    ) {
      environment[key] = value;
    }
  }

  return {
    ...environment,
    HOME: directory,
    GH_CONFIG_DIR: path.join(directory, "github"),
    ...overrides,
  };
}

export function hideT3Code(home: string): string {
  const programs = path.join(home, ".local/bin");
  mkdirSync(programs, { recursive: true });
  writeFileSync(path.join(programs, "t3"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

  return `${programs}:${process.env.PATH}`;
}

export async function runCommand(
  executable: string,
  arguments_: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<void> {
  const child = spawn(executable, arguments_, {
    cwd: repository,
    env: environment,
    stdio: "inherit",
    signal,
  });

  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });

  if (code !== 0) {
    throw new Error(`${executable} exited with ${child.signalCode ?? code}.`);
  }
}

export const owner = {
  email: "owner@e2e.example.test",
  password: "FleetFrog test owner 123",
  displayName: "E2E owner",
};

export async function setUpOwner(url: string, code: string) {
  const response = await fetch(`${url}/auth/set-up`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: url },
    body: JSON.stringify({ ...owner, code }),
  });

  const [cookie] = response.headers.getSetCookie();

  if (!response.ok || cookie === undefined) {
    throw new Error(`Could not set up the hub's owner: ${response.status}`);
  }

  return cookie.split(";", 1).join("");
}

async function flushPendingSignals() {
  await setImmediate();
  await setImmediate();
}

function saveFailureLogs(directory: string) {
  const output = path.join(repository, ".e2e");
  mkdirSync(output, { recursive: true });

  using staging = mkdtempDisposableSync(path.join(output, "failure-"));
  const file = path.join(staging.path, "fleet.log");
  const latest = path.join(output, "last-failure.log");

  appendFileSync(file, `Fleet: ${directory}\n`, { mode: 0o600 });

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".log")) {
      appendFileSync(file, `\n--- ${entry.name} ---\n`);
      appendFileSync(file, readFileSync(path.join(directory, entry.name)));
    }
  }

  const report = path.join(repository, fleetReportDirectory(directory));
  let destination = path.join(report, "fleet.log");

  try {
    mkdirSync(report, { recursive: true });
    copyFileSync(file, destination, constants.COPYFILE_EXCL);
  } catch (error) {
    process.stderr.write(`Could not save ${destination}: ${String(error)}\n`);
    destination = latest;
  }

  renameSync(file, latest);
  process.stderr.write(`E2E failure logs saved in ${destination}\n`);
}

export interface OwnerFleet {
  readonly directory: string;
  readonly url: string;
  readonly createSetUpCode: () => Promise<string>;
  readonly stopHub: () => Promise<void>;
  readonly startHub: () => Promise<void>;
}

async function createOwnerDatabase(signal: AbortSignal) {
  const id = process.env.FLEETFROG_E2E_POSTGRES_CONTAINER;
  const server = process.env.FLEETFROG_E2E_DATABASE_URL;

  if (!id || !server) {
    throw new Error("Run pnpm test:e2e to start the fleet's PostgreSQL server.");
  }

  const name = "owner_" + randomUUID().replaceAll("-", "");
  const url = new URL(server);
  url.pathname = "/" + name;
  const docker = [...localDockerArgs(), "exec", id];

  await promisify(execFile)(
    "docker",
    [
      ...docker,
      "createdb",
      "-U",
      "postgres",
      "-O",
      "fleetfrog_hub",
      "-T",
      "fleetfrog_template",
      name,
    ],
    { signal },
  );

  return {
    id,
    url: url.href,
    close: () =>
      promisify(execFile)("docker", [...docker, "dropdb", "-U", "postgres", "--force", name], {
        timeout: 30_000,
      }),
  };
}

export async function startEnvironment(
  signal: AbortSignal,
  signIn?: (fleet: OwnerFleet) => Promise<string>,
) {
  signal.throwIfAborted();
  const access = signIn ? "owner" : "open";
  const parent = access === "owner" ? fleetDirectory() : undefined;
  const directory = parent ? mkdtempSync(path.join(parent, "owner-")) : createFleetDirectory();
  const logPrefix = parent ? `${path.basename(directory)}-` : "";
  const fixtures = fixturePaths(directory);
  const resources = new AsyncDisposableStack();
  const children: ChildProcess[] = [];

  const environment = inheritedEnvironment(
    {
      FLEETFROG_INSTANCE: "dev",
      FLEETFROG_CONFIG_DIR: path.join(directory, "agent-config"),
      FLEETFROG_DATA_DIR: path.join(directory, "hub-data"),
      FLEETFROG_HOST: "127.0.0.1",
      FLEETFROG_AGENT_TLS: "none",
      FLEETFROG_CHECK_FOR_RELEASES: "false",
      FLEETFROG_WEB_ROOT: path.join(repository, "apps/web/dist"),
      XDG_DATA_HOME: path.join(directory, "agent-data"),
      GIT_CONFIG_GLOBAL: path.join(directory, "gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    },
    directory,
  );

  const start = (
    name: string,
    executable: string,
    arguments_: readonly string[],
    childEnvironment = environment,
  ) => {
    const logPath = path.join(parent ?? directory, `${logPrefix}${name}.log`);
    const log = openSync(logPath, "a");

    try {
      const child = spawn(executable, arguments_, {
        cwd: repository,
        env: childEnvironment,
        stdio: ["ignore", log, log],
      });

      children.push(child);
      resources.defer(() => stop(child));
      child.once("error", (error) => appendFileSync(logPath, `${error.message}\n`));

      return child;
    } finally {
      closeSync(log);
    }
  };

  const close = async (outcome: "finished" | "failed" = "finished") => {
    let failed = true;

    try {
      await resources.disposeAsync();
      failed = outcome === "failed";
    } finally {
      try {
        await flushPendingSignals();

        if (!parent && failed && !signal.aborted) {
          saveFailureLogs(directory);
        }
      } catch (error) {
        process.stderr.write(`Could not save E2E logs: ${String(error)}\n`);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  };

  try {
    const secondHome = path.join(directory, "second-home");
    const [programs, secondPrograms] = [directory, secondHome].map(hideT3Code);
    const initialRepositoryCount = createRepositories(directory, access);

    if (access === "open") {
      const shared = path.join(directory, "FleetFrog Archive");
      mkdirSync(shared);
      writeFileSync(path.join(shared, ".fleetfrog-archive"), randomUUID());
      symlinkSync(shared, path.join(secondHome, "FleetFrog Archive"));
    }

    const copy = path.join(fixtures.secondProjects, "clone-project");

    if (access === "owner") {
      git(directory, "clone", fixtures.clone, copy);
      git(copy, "remote", "set-url", "origin", git(fixtures.clone, "remote", "get-url", "origin"));
    }

    const gitRemote = await startGitRemote(directory);
    resources.defer(gitRemote.close);
    environment.GIT_SSL_CAINFO = gitRemote.certificate;
    const postgres = parent ? undefined : startPostgres("tests");
    const database = postgres ?? (await createOwnerDatabase(signal));

    const stopOnExit = () => {
      for (const child of children) {
        child.kill("SIGKILL");
      }

      postgres?.kill();
    };

    process.once("exit", stopOnExit);
    resources.defer(async () => {
      process.off("exit", stopOnExit);
      await database.close();
    });

    const dashboardPort = await freePort();
    const agentPort = await freePort();
    const url = `http://127.0.0.1:${dashboardPort}`;
    const agentUrl = `ws://127.0.0.1:${agentPort}`;
    environment.FLEETFROG_DASHBOARD_PORT = String(dashboardPort);
    environment.FLEETFROG_AGENT_PORT = String(agentPort);
    environment.FLEETFROG_AGENT_URL = agentUrl;

    const hubEnvironment: NodeJS.ProcessEnv = {
      ...environment,
      FLEETFROG_DATABASE_URL: database.url,
    };

    if (access === "open") {
      hubEnvironment.FLEETFROG_AUTH_MODE = "none";
    }

    let hub: ChildProcess | undefined;

    const startHub = async () => {
      hub = start(
        "hub",
        process.execPath,
        ["--import", "./tools/e2e/testHubFetch.ts", "apps/hub/dist/main.mjs"],
        hubEnvironment,
      );

      const deadline = Date.now() + 30_000;

      let ready = false;

      while (!ready) {
        signal.throwIfAborted();

        if (hub.exitCode !== null || hub.signalCode !== null) {
          throw new Error("Hub stopped during startup.");
        }

        try {
          const response = await fetch(`${url}/auth/session`, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(1_000)]),
          });

          if (response.ok) {
            ready = true;
          }
          // oxlint-disable-next-line eslint/no-empty -- The hub has started but its HTTP listener isn't ready yet.
        } catch {}

        if (!ready && Date.now() >= deadline) {
          throw new Error("Hub did not start within 30 seconds.");
        }

        if (!ready) {
          await setTimeout(100, undefined, { signal });
        }
      }
    };

    const stopHub = async () => {
      if (hub) {
        await stop(hub);
      }
    };

    await startHub();

    const createSetUpCode = async () => {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ["apps/hub/dist/command.mjs", "set-up-code"],
        { cwd: repository, env: hubEnvironment },
      );

      return stdout.split("\n", 1).join("");
    };

    const dashboard = { directory, url, createSetUpCode, stopHub, startHub };
    const connection = { signal, cookie: signIn ? await signIn(dashboard) : "" };

    await withDashboard(
      url,
      (client) =>
        Effect.gen(function* () {
          for (const target of [
            {
              name: "E2E machine",
              prefix: "agent",
              home: directory,
              programs,
              roots: fixtures.projects,
              archive: fixtures.archive,
            },
            {
              name: "E2E clone machine",
              prefix: "second-agent",
              home: secondHome,
              programs: secondPrograms,
              roots: fixtures.secondProjects,
              archive: path.join(directory, "second-archive"),
            },
          ]) {
            const targetEnvironment = {
              ...environment,
              HOME: target.home,
              PATH: target.programs,
              FLEETFROG_CONFIG_DIR: path.join(directory, `${target.prefix}-config`),
              XDG_DATA_HOME: path.join(directory, `${target.prefix}-data`),
              XDG_STATE_HOME: path.join(directory, `${target.prefix}-state`),
            };

            const offer = yield* client.CreatePairingOffer({
              purpose: null,
              features: { repositories: true, sessions: true },
            });

            const invitation = encodePairingString({
              agentUrl,
              code: offer.code,
              certificateFingerprint: offer.certificateFingerprint,
            });

            yield* Effect.promise(() =>
              runCommand(agentBinary, ["agent", "pair", invitation], targetEnvironment, signal),
            );

            const configText = yield* Effect.sync(() =>
              readFileSync(path.join(directory, `${target.prefix}-config/agent.json`), "utf8"),
            );

            const config = yield* Schema.decodeEffect(
              Schema.fromJsonString(Schema.Struct({ machineId: MachineId })),
            )(configText);

            yield* Effect.sync(() =>
              writeFileSync(
                path.join(directory, `${target.prefix}-config/menu-bar.json`),
                '{"visible":false}',
              ),
            );

            yield* client.SetDiscoveryRoots({
              machineId: config.machineId,
              action: "Add",
              path: target.roots,
            });
            yield* client.SetArchiveFolder({ machineId: config.machineId, folder: target.archive });
            yield* client.RenameMachine({ machineId: config.machineId, customName: target.name });
            yield* Effect.promise(() =>
              runCommand(agentBinary, ["agent", "deny", "update"], targetEnvironment, signal),
            );
            start(target.prefix, agentBinary, ["agent", "run"], targetEnvironment);
          }

          yield* client.UpdatePolling({
            patch: {
              idleStatusSeconds: 5,
              watchingStatusSeconds: 5,
              discoverySeconds: 5,
              githubSeconds: 3600,
            },
          });
        }),
      connection,
    );
    await withDashboard(
      url,
      (client) =>
        client.WatchFleet().pipe(
          fleetsFrom,
          Stream.filter(
            (fleet) =>
              fleet.machines.length === 2 &&
              fleet.machines.every((machine) => machine.connection._tag === "Online") &&
              fleet.repositories.length === initialRepositoryCount &&
              (access === "open" ||
                fleet.repositories.some((repo) =>
                  repo.checkouts.some(({ checkout }) => checkout.path === copy),
                )),
          ),
          Stream.take(1),
          Stream.runDrain,
        ),
      connection,
    );

    return { ...dashboard, close, database };
  } catch (error) {
    try {
      await close("failed");
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "E2E startup and cleanup failed.", {
        cause: cleanupError,
      });
    }

    throw new Error("E2E environment failed.", { cause: error });
  }
}
