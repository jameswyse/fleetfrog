import { AsyncResult } from "effect/reactivity";

declare module "effect/reactivity/Reactivity" {
  interface Keys {
    readonly clients: never;
    readonly saves: never;
  }
}

export const pushed = {
  staleTime: 0,
  refetchInterval: (result: AsyncResult.AsyncResult<unknown, unknown>) =>
    AsyncResult.isFailure(result) ? "30 seconds" : "5 minutes",
} as const;
