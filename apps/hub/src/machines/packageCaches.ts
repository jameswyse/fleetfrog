import { Context, Effect, Layer } from "effect";

import { PackageCacheResult } from "@fleetfrog/protocol/domain/packageCaches";

import { makeAgentQueries } from "../agents/makeAgentQueries.ts";

const makeQueries = () =>
  makeAgentQueries<PackageCacheResult | null>({
    timeout: "61 minutes",
    onTimeout: () => null,
    unanswered: (message) => PackageCacheResult.cases.Failed.make({ message }),
  });

export class PackageCacheQueries extends Context.Service<
  PackageCacheQueries,
  ReturnType<typeof makeQueries>
>()("fleetfrog/PackageCacheQueries") {
  static readonly layer = Layer.effect(this, Effect.sync(makeQueries));
}
