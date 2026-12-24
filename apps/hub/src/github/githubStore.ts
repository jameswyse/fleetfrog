import { Context, Layer, Schema } from "effect";

import { GithubOwner, GithubToken } from "@fleetfrog/protocol/domain/github";

import { makeConnectionStore } from "../connections/connectionStore.ts";

import type { ConnectionStore } from "../connections/connectionStore.ts";

const GithubConnection = Schema.Struct({
  owner: GithubOwner,
  token: GithubToken,
  login: Schema.String,
});
export type GithubConnection = typeof GithubConnection.Type;

const GithubConnections = Schema.NonEmptyArray(GithubConnection);
export type GithubConnections = typeof GithubConnections.Type;

export class GithubStore extends Context.Service<GithubStore, ConnectionStore<GithubConnections>>()(
  "fleetfrog/GithubStore",
) {
  static readonly layer = Layer.effect(this)(makeConnectionStore("github_json", GithubConnections));
}
