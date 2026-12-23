import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const firstMigration = '\t"0001_initial": ';

export function bundleWithAnotherMigration(image: string) {
  const run = (...command: readonly string[]) =>
    String(
      execFileSync("docker", ["run", "--rm", "--entrypoint", "", image, ...command], {
        maxBuffer: 1024 ** 3,
      }),
    );

  const [file, ...others] = run("grep", "-rl", '"0001_initial": ', "/app/dist").trim().split("\n");
  assert(file !== undefined && others.length === 0, "The migrations aren't in one file");

  const text = run("cat", file);
  assert(text.includes(firstMigration), "The bundle lists its migrations in another way");

  return {
    file,
    text: text.replace(firstMigration, `\t"9999_newer": Effect.void,\n${firstMigration}`),
  };
}
