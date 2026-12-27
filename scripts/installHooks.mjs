import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

function gitPath(...args) {
  return path.normalize(
    execFileSync("git", ["rev-parse", "--path-format=absolute", ...args], {
      encoding: "utf8",
    }).trimEnd(),
  );
}

if (process.env.HUSKY !== "0" && !process.env.CI && existsSync(".git")) {
  const { default: husky } = await import("husky");

  const hooksDirectory = path.join(gitPath("--git-common-dir"), "husky");
  const dispatchers = path.join(hooksDirectory, "_");
  const linked = statSync(".git").isFile();

  if (
    !linked ||
    gitPath("--git-path", "hooks") !== dispatchers ||
    !existsSync(path.join(dispatchers, "husky.sh"))
  ) {
    const error = husky(hooksDirectory);

    if (error) {
      throw new Error(error);
    }
  }

  for (const entry of readdirSync(".husky", { withFileTypes: true })) {
    if (entry.isFile() && !entry.name.startsWith(".")) {
      const destination = path.join(hooksDirectory, entry.name);

      if (linked && existsSync(destination)) {
        continue;
      }

      writeFileSync(
        destination,
        'hook=".husky/$(basename "$0")"\nif [ -f "$hook" ]; then\n  sh -e "$hook" "$@"\nfi\n',
      );
    }
  }
}
