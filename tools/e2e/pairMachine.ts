import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

import { agentBinary, inheritedEnvironment } from "./environment.ts";

export async function startPairing(hub: string, directory: string, name: string) {
  const home = path.join(directory, name);
  mkdirSync(home);

  for (const program of ["open", "xdg-open"]) {
    symlinkSync("/usr/bin/true", path.join(home, program));
  }

  const child = spawn(agentBinary, ["agent", "pair", hub], {
    env: {
      ...inheritedEnvironment({ FLEETFROG_CONFIG_DIR: path.join(home, "config") }, home),
      PATH: home,
      DISPLAY: ":0",
      SSH_CONNECTION: "",
      SSH_TTY: "",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });

  const exit = once(child, "exit");
  const output: string[] = [];
  const lines = createInterface({ input: child.stderr });

  const link = await new Promise<string>((resolve, reject) => {
    lines.on("line", (line) => {
      output.push(line);

      if (line.startsWith(hub)) {
        resolve(line);
      }
    });
    lines.once("close", () => reject(new Error(output.join("\n"))));
  });

  return {
    link,
    machine: new URL(link).searchParams.get("name") ?? "",
    cancel: async () => {
      child.kill();
      await exit;
    },
    result: async () => {
      await exit;

      return { paired: child.exitCode === 0, output: output.join("\n") };
    },
  };
}
