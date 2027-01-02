import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";

const cargoTest = ["test", "--locked"];
const testArguments = process.argv.slice(2);
const atOnce = Number(process.env.AGENT_TEST_TARGETS_AT_ONCE ?? 0);

if (!Number.isInteger(atOnce) || atOnce < 0) {
  throw new Error("AGENT_TEST_TARGETS_AT_ONCE must be a whole number of test targets.");
}

if (atOnce === 0) {
  const { status } = spawnSync("cargo", [...cargoTest, ...testArguments], { stdio: "inherit" });
  process.exit(status ?? 1);
}

const build = spawnSync(
  "cargo",
  [...cargoTest, "--no-run", "--message-format=json-render-diagnostics"],
  { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] },
);

if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

const targetSelection = ({ kind, name }) => {
  if (kind.includes("test")) {
    return ["--test", name];
  }

  if (kind.includes("bin")) {
    return ["--bin", name];
  }

  if (kind.includes("lib")) {
    return ["--lib"];
  }

  throw new Error(`Can't run the ${kind.join(", ")} test target ${name}.`);
};

const waiting = build.stdout
  .split("\n")
  .filter((line) => line.startsWith("{"))
  .map((line) => JSON.parse(line))
  .filter((message) => message.profile?.test === true && message.executable)
  .map((message) => targetSelection(message.target));

if (waiting.length === 0) {
  throw new Error("cargo built no test targets.");
}

const failed = [];

const runWaitingTargets = async () => {
  for (let target = waiting.shift(); target; target = waiting.shift()) {
    const output = [];

    const child = spawn("cargo", [...cargoTest, ...target, ...testArguments], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => output.push(chunk));
    const [status] = await once(child, "close");
    process.stdout.write(Buffer.concat(output));

    if (status !== 0) {
      failed.push(target.join(" "));
    }
  }
};

await Promise.all(Array.from({ length: atOnce }, runWaitingTargets));

if (failed.length > 0) {
  console.error(`These test targets failed: ${failed.join(", ")}`);
  process.exitCode = 1;
}
