import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const marker = "FleetFrog local test environment\n";

function pidNamespace() {
  if (process.platform !== "linux") {
    return process.platform;
  }

  try {
    return statSync("/proc/self/ns/pid").ino;
  } catch {
    return undefined;
  }
}

const temporaryRoot = realpathSync(process.platform === "linux" ? "/var/tmp" : "/tmp");
const namespace = pidNamespace();
const prefix = `fleetfrog-e2e-${namespace ?? "unknown"}-`;

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
}

function launcherPid(name: string) {
  const match =
    name.startsWith(prefix) && /^([1-9][0-9]*)-[A-Za-z0-9]{6}$/.exec(name.slice(prefix.length));

  return match ? Number(match[1]) : undefined;
}

function removeEndedFleets() {
  for (const name of readdirSync(temporaryRoot)) {
    const owner = launcherPid(name);

    if (owner === undefined || isRunning(owner)) {
      continue;
    }

    const directory = path.join(temporaryRoot, name);

    try {
      const stats = lstatSync(directory);

      if (!stats.isDirectory() || stats.uid !== process.getuid?.()) {
        continue;
      }

      const active = readdirSync(directory).some((entry) => {
        const runner = /^\.runner-([1-9][0-9]*)$/.exec(entry);

        return runner && isRunning(Number(runner[1]));
      });

      if (!active) {
        rmSync(directory, { recursive: true, force: true });
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        process.stderr.write(`Could not clean up ${directory}: ${String(error)}\n`);
      }
    }
  }
}

export function createFleetDirectory() {
  if (namespace !== undefined) {
    removeEndedFleets();
  }

  const directory = mkdtempSync(path.join(temporaryRoot, `${prefix}${process.pid}-`));
  writeFileSync(path.join(directory, ".fleetfrog-e2e"), marker);

  return directory;
}

function currentFleet() {
  const directory = process.env.FLEETFROG_E2E_DIR;
  const owner = directory && launcherPid(path.basename(directory));

  if (
    !directory ||
    !owner ||
    path.dirname(directory) !== temporaryRoot ||
    readFileSync(path.join(directory, ".fleetfrog-e2e"), "utf8") !== marker
  ) {
    throw new Error("Run the e2e suite through pnpm test:e2e to create an isolated environment.");
  }

  return { directory, owner };
}

export function fleetDirectory() {
  return currentFleet().directory;
}

export function fleetReportDirectory(directory: string) {
  return path.join(".e2e", "runs", path.basename(directory));
}

export function registerFleetRunner() {
  const { directory, owner } = currentFleet();
  writeFileSync(path.join(directory, `.runner-${process.pid}`), "");

  if (!isRunning(owner)) {
    throw new Error("The e2e launcher stopped before the runner started.");
  }

  return directory;
}
