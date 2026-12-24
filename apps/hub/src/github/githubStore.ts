import { Context, Layer, Schema } from "effect";

import { GithubToken } from "@fleetfrog/protocol/domain/github";

import { makeConnectionStore } from "../connections/connectionStore.ts";

import type { ConnectionStore } from "../connections/connectionStore.ts";

const GithubConnection = Schema.Struct({ token: GithubToken, login: Schema.String });
export type GithubConnection = typeof GithubConnection.Type;

export class GithubStore extends Context.Service<GithubStore, ConnectionStore<GithubConnection>>()(
  "fleetfrog/GithubStore",
) {
  static readonly layer = Layer.effect(this)(makeConnectionStore("github_json", GithubConnection));
}
