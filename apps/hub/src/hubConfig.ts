import { isIP } from "node:net";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { Config, Context, Effect, FileSystem, Layer, Schema, SchemaTransformation } from "effect";

import type { FolderLocation } from "./backups/mountedFolder.ts";

const WebSocketUrl = Schema.String.check(
  Schema.makeFilter(
    (url) =>
      (URL.canParse(url) && ["ws:", "wss:"].includes(new URL(url).protocol)) ||
      "must be a ws:// or wss:// URL",
  ),
);

const HostName = Schema.Trim.pipe(
  Schema.decodeTo(
    Schema.String.check(
      Schema.makeFilter(
        (name) =>
          (URL.canParse(`http://${name}`) && new URL(`http://${name}`).hostname === name) ||
          "must be host names without ports, such as fleetfrog.example.com",
      ),
    ),
    SchemaTransformation.toLowerCase(),
  ),
);

const AddressRange = Schema.Trim.check(
  Schema.makeFilter((range) => {
    const [address = "", prefix, ...rest] = range.split("/");
    const longest = isIP(address) === 4 ? 32 : 128;

    return (
      (isIP(address) !== 0 &&
        rest.length === 0 &&
        (prefix === undefined || (/^\d{1,3}$/u.test(prefix) && Number(prefix) <= longest))) ||
      "must be IP addresses or ranges, such as 192.0.2.10 or 192.0.2.0/24"
    );
  }),
);

function listed(name: string, item: typeof HostName | typeof AddressRange) {
  return Config.Array(item, name).pipe(
    Config.map((items) => (items.length === 0 ? null : items)),
    Config.withDefault(null),
  );
}

const AgentTransport = Config.Literals(["self-signed", "none"], "FLEETFROG_AGENT_TLS");

export class HubConfig extends Context.Service<
  HubConfig,
  {
    readonly dataDirectory: string;
    readonly backupFolder?: FolderLocation;
    readonly libraryDirectory: string;
    readonly host: string | null;
    readonly dashboardPort: number;
    readonly agentPort: number;
    readonly agentTls: "self-signed" | "none";
    readonly agentUrl: string | null;
    readonly tailscaleSocket: string | null;
    readonly dashboardSocket: string | null;
    readonly webRoot: string | null;
    readonly authModeOverride: "none" | null;
    readonly allowedHosts: ReadonlyArray<string> | null;
    readonly trustedProxies: ReadonlyArray<string> | null;
    readonly checkForReleases: boolean;
    readonly projects: "memory" | "cluster";
    readonly demo: boolean;
  }
>()("fleetfrog/HubConfig") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const config = yield* Config.all({
        dataDirectory: Config.String("FLEETFROG_DATA_DIR").pipe(Config.withDefault("data")),
        host: Config.NonEmptyString("FLEETFROG_HOST").pipe(Config.withDefault(null)),
        dashboardPort: Config.Port("FLEETFROG_DASHBOARD_PORT").pipe(Config.withDefault(7420)),
        agentPort: Config.Port("FLEETFROG_AGENT_PORT").pipe(Config.withDefault(7421)),
        agentTls: AgentTransport.pipe(Config.withDefault("self-signed" as const)),
        agentUrl: Config.schema(WebSocketUrl, "FLEETFROG_AGENT_URL").pipe(Config.withDefault(null)),
        tailscaleSocket: Config.NonEmptyString("FLEETFROG_TAILSCALE_SOCKET").pipe(
          Config.withDefault(null),
        ),
        dashboardSocket: Config.NonEmptyString("FLEETFROG_DASHBOARD_SOCKET").pipe(
          Config.withDefault(null),
        ),
        webRoot: Config.NonEmptyString("FLEETFROG_WEB_ROOT").pipe(Config.withDefault(null)),
        authModeOverride: Config.Literals(["none"], "FLEETFROG_AUTH_MODE").pipe(
          Config.withDefault(null),
        ),
        allowedHosts: listed("FLEETFROG_ALLOWED_HOSTS", HostName),
        trustedProxies: listed("FLEETFROG_TRUSTED_PROXIES", AddressRange),
        checkForReleases: Config.Boolean("FLEETFROG_CHECK_FOR_RELEASES").pipe(
          Config.withDefault(true),
        ),
        demo: Config.Boolean("FLEETFROG_DEMO").pipe(Config.withDefault(false)),
      });

      if (config.demo) {
        const fs = yield* FileSystem.FileSystem;

        const libraryDirectory = yield* fs.makeTempDirectoryScoped({
          prefix: "fleetfrog-library-",
        });

        return {
          ...config,
          dataDirectory: yield* fs.makeTempDirectoryScoped({ prefix: "fleetfrog-demo-hub-" }),
          backupFolder: {
            directory: path.join(libraryDirectory, "backups"),
            mounts: "/proc/self/mountinfo",
          },
          libraryDirectory,
          projects: "memory" as const,
          authModeOverride: null,
          checkForReleases: false,
        };
      }

      return {
        ...config,
        libraryDirectory: path.join(config.dataDirectory, "library"),
        projects: "cluster" as const,
      };
    }),
  ).pipe(Layer.provide(NodeFileSystem.layer));
}
