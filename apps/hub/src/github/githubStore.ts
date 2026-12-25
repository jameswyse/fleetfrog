import { Context, Layer, Schema } from "effect";

import { GithubOwner, GithubToken } from "@fleetfrog/protocol/domain/github";

import { makeConnectionStore } from "../connections/connectionStore.ts";

import type { IgnoredGithubOwnerChange } from "@fleetfrog/protocol/domain/github";

import type { ConnectionStore } from "../connections/connectionStore.ts";

const GithubConnection = Schema.Struct({
  owner: GithubOwner,
  token: GithubToken,
  login: Schema.String,
});
export type GithubConnection = typeof GithubConnection.Type;

const GithubSettings = Schema.Struct({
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

export class GithubStore extends Context.Service<GithubStore, ConnectionStore<GithubSettings>>()(
  "fleetfrog/GithubStore",
) {
  static readonly layer = Layer.effect(this)(makeConnectionStore("github_json", GithubSettings));
}
