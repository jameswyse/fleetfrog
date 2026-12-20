import { execFileSync } from "node:child_process";

export function localDockerArgs() {
  const [context, host] = execFileSync(
    "docker",
    ["context", "inspect", "--format", "{{.Name}} {{.Endpoints.docker.Host}}"],
    { encoding: "utf8" },
  )
    .trim()
    .split(" ");

  if (
    !context ||
    !host ||
    !/^(unix:|npipe:|tcp:\/\/(localhost|127\.0\.0\.1|\[::1\]):[0-9]+$)/.test(host)
  ) {
    throw new Error("Choose a local Docker context to run FleetFrog tests or demos.");
  }

  return context === "default" ? ["--host", host] : ["--context", context];
}
