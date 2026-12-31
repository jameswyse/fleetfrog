import { Effect, Option, Schedule, Schema, Stream, SubscriptionRef } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { compareVersions } from "@fleetfrog/protocol/domain/agentUpdate";

import type { MachineInfo } from "@fleetfrog/protocol/domain/machine";

const linuxArm = "fleetfrog-linux-aarch64";
const linuxIntel = "fleetfrog-linux-x86_64";
const mac = "fleetfrog-macos-aarch64";
const windowsArm = "fleetfrog-windows-aarch64.exe";
const windowsIntel = "fleetfrog-windows-x86_64.exe";
const ed25519Signature = "SHA256SUMS.sig";
const mlDsaSignature = "SHA256SUMS.ml-dsa-87.sig";

const Release = Schema.Struct({
  tag_name: Schema.String,
  draft: Schema.Boolean,
  assets: Schema.Array(
    Schema.Struct({ name: Schema.String, state: Schema.String, size: Schema.Int }),
  ),
});

const binaries = [linuxArm, linuxIntel, mac, windowsArm, windowsIntel];

export function missingDownload(version: string, message: string) {
  return (
    message === `There is no FleetFrog ${version} release on GitHub.` ||
    [ed25519Signature, mlDsaSignature].some(
      (name) =>
        message ===
        `FleetFrog ${version} has no ${name}, so the release's signature didn't check out and it wasn't installed.`,
    ) ||
    binaries.some((name) => message === `FleetFrog ${version} has no ${name} to download.`)
  );
}

export type AgentRelease = "checking" | "unknown" | ReadonlySet<string> | null;

export const checkedRelease = Effect.fnUntraced(function* (
  release: SubscriptionRef.SubscriptionRef<AgentRelease>,
) {
  const current = yield* SubscriptionRef.get(release);

  if (current !== "checking") {
    return current;
  }

  return yield* SubscriptionRef.changes(release).pipe(
    Stream.filter((files) => files !== "checking"),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
});

export function waitingForRelease(release: AgentRelease, info: MachineInfo) {
  if (release === null || release === "unknown") {
    return false;
  }

  if (release === "checking") {
    return true;
  }

  if (info.platform === "darwin") {
    return !release.has(mac);
  }

  const [arm, intel] =
    info.platform === "windows" ? [windowsArm, windowsIntel] : [linuxArm, linuxIntel];

  switch (info.system?.architecture ?? "") {
    case "arm64":
    case "aarch64":
      return !release.has(arm);
    case "x64":
    case "x86_64":
      return !release.has(intel);
    default:
      return !release.has(arm) || !release.has(intel);
  }
}

const check = Effect.fn("AgentRelease.check")(
  function* (version: string) {
    const tag = `v${version}`;
    const url = `https://api.github.com/repos/jameswyse/fleetfrog/releases/tags/${tag}`;

    const response = yield* HttpClient.execute(
      HttpClientRequest.get(url).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.setHeader("user-agent", "FleetFrog"),
      ),
    );

    if (response.status === 404) {
      return new Set<string>();
    }

    const release = yield* HttpClientResponse.filterStatusOk(response).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Release)),
    );

    const files = new Set(
      release.assets
        .filter(({ state, size }) => state === "uploaded" && size > 0)
        .map(({ name }) => name),
    );

    if (
      release.draft ||
      release.tag_name !== tag ||
      !files.has("SHA256SUMS") ||
      !files.has(ed25519Signature) ||
      (compareVersions(version, "2.0.0") >= 0 && !files.has(mlDsaSignature))
    ) {
      return new Set<string>();
    }

    return binaries.every((name) => files.has(name)) ? null : files;
  },
  Effect.timeout("5 seconds"),
  Effect.provideService(HttpClient.TracerPropagationEnabled, false),
  Effect.provide(FetchHttpClient.layer),
  Effect.catch((error) =>
    Effect.logDebug("Couldn't check for agent downloads.", error).pipe(
      Effect.as("unknown" as const),
    ),
  ),
);

export const watchAgentRelease = Effect.fn("AgentRelease.watch")(function* (
  version: string,
  enabled: boolean,
) {
  const release = yield* SubscriptionRef.make<AgentRelease>(enabled ? "checking" : null);

  if (enabled) {
    let previousError = false;

    yield* check(version).pipe(
      Effect.tap((files) =>
        SubscriptionRef.update(release, (previous) => {
          const keep = files === "unknown" && !previousError && previous !== "checking";
          previousError = files === "unknown";

          return keep ? previous : files;
        }),
      ),
      Effect.repeat({ schedule: Schedule.spaced("2 minutes"), until: (files) => files === null }),
      Effect.forkScoped,
    );
  }

  return release;
});
