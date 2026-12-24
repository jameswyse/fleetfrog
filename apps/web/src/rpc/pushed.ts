declare module "effect/reactivity/Reactivity" {
  interface Keys {
    readonly clients: never;
    readonly saves: never;
  }
}

export const pushed = { staleTime: 0, refetchInterval: "5 minutes" } as const;
