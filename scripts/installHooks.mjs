import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

if (process.env.HUSKY !== "0" && !process.env.CI && existsSync(".git")) {
  const { default: husky } = await import("husky");

  const commonDirectory = execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { encoding: "utf8" },
  ).trim();

  const hooksDirectory = path.join(commonDirectory, "husky");
  const linked = statSync(".git").isFile();

  if (!linked || !existsSync(path.join(hooksDirectory, "_", "husky.sh"))) {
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
