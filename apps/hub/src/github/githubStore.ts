import { Context, Effect, Layer, Schema } from "effect";

import { GithubOwner, GithubToken } from "@fleetfrog/protocol/domain/github";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { makeConnectionStore } from "../connections/connectionStore.ts";

import type { IgnoredGithubOwnerChange } from "@fleetfrog/protocol/domain/github";

import type { ConnectionStore } from "../connections/connectionStore.ts";
import type { RecordChange } from "../settings/changeSettings.ts";

const GithubConnection = Schema.Struct({
  owner: GithubOwner,
  token: GithubToken,
  login: Schema.String,
  verified: Schema.optionalKey(Schema.Struct({ user: UserId, id: Schema.String })),
});
export type GithubConnection = typeof GithubConnection.Type;

export const GithubSettings = Schema.Struct({
  connections: Schema.Array(GithubConnection),
  ignored: Schema.Array(GithubOwner),
});
export type GithubSettings = typeof GithubSettings.Type;

export function changeIgnoredOwners(
  settings: GithubSettings | null,
  { owner, ignored }: IgnoredGithubOwnerChange,
): GithubSettings | null {
  if (
    settings === null ||
    settings.ignored.includes(owner) === ignored ||
    settings.connections.some((connection) => connection.owner === owner)
  ) {
    return settings;
  }

  return {
    ...settings,
    ignored: ignored
      ? [...settings.ignored, owner]
      : settings.ignored.filter((other) => other !== owner),
  };
}

export function saveIgnoredOwners<R, E = never>(
  store: ConnectionStore<GithubSettings>,
  change: IgnoredGithubOwnerChange,
  record: RecordChange<R>,
  check?: (previous: GithubSettings | null) => Effect.Effect<void, E>,
) {
  return store.save(
    (settings) => changeIgnoredOwners(settings, change),
    Effect.fnUntraced(function* (previous) {
      if (check) {
        yield* check(previous);
      }

      if (changeIgnoredOwners(previous, change) !== previous) {
        yield* record({ _tag: "IgnoredGithubOwnersChanged", ...change });
      }
    }),
  );
}

export class GithubStore extends Context.Service<GithubStore, ConnectionStore<GithubSettings>>()(
  "fleetfrog/GithubStore",
) {
  static readonly layer = Layer.effect(this)(makeConnectionStore("github_json", GithubSettings));
}
