import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { freePort } from "../../tools/e2e/environment.ts";

export type Installation = ReturnType<typeof installation>;

export async function unusedPorts() {
  return { dashboard: await freePort(), agents: await freePort() };
}

export function installation({
  name,
  image,
  composeFile,
  directory,
  ports,
  databasePassword,
}: {
  readonly name: string;
  readonly image: string;
  readonly composeFile: string;
  readonly directory: string;
  readonly ports: Awaited<ReturnType<typeof unusedPorts>>;
  readonly databasePassword: string;
}) {
  mkdirSync(directory, { recursive: true });
  const override = path.join(directory, `${name}.yaml`);

  writeFileSync(
    override,
    `services:
  hub:
    image: ${image}
    ports: !override
      - "127.0.0.1:${ports.dashboard}:7420"
      - "127.0.0.1:${ports.agents}:7421"
`,
  );

  function compose(arguments_: readonly string[], input?: string | Uint8Array) {
    return execFileSync(
      "docker",
      ["compose", "--project-name", name, "--file", composeFile, "--file", override, ...arguments_],
      {
        env: { ...process.env, FLEETFROG_DATABASE_PASSWORD: databasePassword },
        input,
        maxBuffer: 1024 ** 3,
        stdio: ["pipe", "pipe", "inherit"],
      },
    );
  }

  function start() {
    try {
      compose(["up", "--detach", "--wait", "--wait-timeout", "120"]);
    } catch (error) {
      process.stderr.write(compose(["logs", "--no-color"]));
      throw error;
    }
  }

  return {
    url: `http://127.0.0.1:${ports.dashboard}`,
    agentUrl: `wss://127.0.0.1:${ports.agents}`,
    compose,
    start,
    remove: () => compose(["down", "--volumes", "--timeout", "5"]),
  };
}
