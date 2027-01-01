import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runCommand } from "../../tools/e2e/environment.ts";
import { freePort } from "../../tools/e2e/freePort.ts";

export type Installation = ReturnType<typeof installation>;

export const storageKey = { accessKeyId: "gardener", secretAccessKey: "gardener-secret" };

interface BundleFile {
  readonly file: string;
  readonly text: string;
}

function installation({
  name,
  image,
  composeFile,
  directory,
  ports,
  databasePassword,
  bundle,
}: {
  readonly name: string;
  readonly image: string;
  readonly composeFile: string;
  readonly directory: string;
  readonly ports: { readonly dashboard: number; readonly agents: number };
  readonly databasePassword: string;
  readonly bundle: BundleFile | undefined;
}) {
  const settings = mkdtempSync(path.join(directory, `${name}-`));
  const override = path.join(settings, "override.yaml");
  const replacement = path.join(settings, "bundle.mjs");

  if (bundle) {
    writeFileSync(replacement, bundle.text, { mode: 0o644 });
  }

  writeFileSync(
    override,
    `services:
  hub:
    image: ${image}
    environment:
      FLEETFROG_CHECK_FOR_RELEASES: "false"
    ports: !override
      - "127.0.0.1:${ports.dashboard}:7420"
      - "127.0.0.1:${ports.agents}:7421"
    volumes:
      - hub:/data
${bundle ? `      - ${replacement}:${bundle.file}:ro\n` : ""}  storage:
    image: versity/versitygw:v1.12.0
    profiles: [storage]
    command: [posix, /storage]
    environment:
      ROOT_ACCESS_KEY: ${storageKey.accessKeyId}
      ROOT_SECRET_KEY: ${storageKey.secretAccessKey}
    tmpfs: /storage
`,
  );

  const project = ["compose", "--project-name", name, "--file", composeFile, "--file", override];
  const env = { ...process.env, FLEETFROG_DATABASE_PASSWORD: databasePassword };

  function compose(arguments_: readonly string[], input?: string | Uint8Array) {
    return execFileSync("docker", [...project, ...arguments_], {
      env,
      input,
      maxBuffer: 1024 ** 3,
      stdio: ["pipe", "pipe", "inherit"],
    });
  }

  function kill(service: string) {
    const container = String(compose(["ps", "--quiet", service])).trim();
    compose(["kill", service]);
    execFileSync("docker", ["wait", container]);
  }

  async function start() {
    try {
      await runCommand(
        "docker",
        [...project, "up", "--detach", "--wait", "--wait-timeout", "120"],
        env,
      );
    } catch (error) {
      process.stderr.write(compose(["logs", "--no-color"]));
      throw error;
    }
  }

  return {
    url: `http://127.0.0.1:${ports.dashboard}`,
    agentUrl: `wss://127.0.0.1:${ports.agents}`,
    compose,
    kill,
    start,
    remove: () => compose(["--profile", "*", "down", "--volumes", "--timeout", "5"]),
  };
}

export const publishedComposeFile = fileURLToPath(new URL("../../compose.yaml", import.meta.url));

function ignoreOwnDataFolders() {
  for (const name of Object.keys(process.env)) {
    if (/^XDG_\w+_HOME$/.test(name)) {
      delete process.env[name];
    }
  }
}

export async function temporaryInstallations() {
  ignoreOwnDataFolders();

  const prefix = `fleetfrog-test-${process.pid}`;
  const directory = mkdtempSync(path.join(tmpdir(), `${prefix}-`));

  const settings = {
    directory,
    ports: { dashboard: await freePort(), agents: await freePort() },
    databasePassword: `${randomBytes(16).toString("hex")} #$'/@:%`,
  };

  const installed: Installation[] = [];

  process.once("exit", () => {
    for (const { remove } of installed) {
      remove();
    }

    rmSync(directory, { recursive: true });
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => process.exit(1));
  }

  function install(
    name: string,
    image: string,
    {
      composeFile = publishedComposeFile,
      bundle,
    }: { readonly composeFile?: string; readonly bundle?: BundleFile } = {},
  ) {
    const created = installation({
      ...settings,
      name: `${prefix}-${name}`,
      image,
      composeFile,
      bundle,
    });

    installed.push(created);

    return created;
  }

  return { directory, install };
}

export function refusalOf({ compose }: Installation, command: string, input?: Uint8Array) {
  try {
    compose(["run", "--rm", "-T", "hub", "sh", "-c", `${command} 2>&1`], input);
  } catch (error) {
    assert(error instanceof Error && "stdout" in error);

    return String(error.stdout);
  }

  throw new Error(`${command} went ahead`);
}

export const query = ({ compose }: Installation, statement: string) =>
  compose(["exec", "-T", "postgres", "psql", "-U", "fleetfrog", "-c", statement]);

export async function step<A>(description: string, run: () => A | Promise<A>) {
  const started = performance.now();
  const result = await run();
  process.stdout.write(`${description} (${Math.round(performance.now() - started)} ms)\n`);

  return result;
}
