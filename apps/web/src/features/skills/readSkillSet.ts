import { Effect, Schema } from "effect";
import { Command, Component, Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { OwnedMachineSkills } from "@fleetfrog/protocol/skills/installedSkills";
import { SkillSet, SkillVersionContents, VersionNumber } from "@fleetfrog/protocol/skills/skillSet";
import { SkillSources } from "@fleetfrog/protocol/skills/skillUpdate";

const options = {
  error: ClientError,
  ...pushed,
  reactivityKeys: () => ["skills"] as const,
} as const;

export class ReadSkillSet extends Query.Service<ReadSkillSet>()("Skills/set", {
  ...options,
  args: { owner: Schema.String },
  success: SkillSet,
}) {
  static readonly layer = this.toLayer(
    Effect.flatMap(OwnerClient, (api) =>
      stayRefused(({ owner }: { readonly owner: string }) =>
        api.request(owner, (client) => client("ReadSkills", {})),
      ),
    ),
  );
}

export class ReadSkillSources extends Query.Service<ReadSkillSources>()("Skills/sources", {
  ...options,
  args: { owner: Schema.String },
  success: SkillSources,
}) {
  static readonly layer = this.toLayer(
    Effect.flatMap(OwnerClient, (api) =>
      stayRefused(({ owner }: { readonly owner: string }) =>
        api.request(owner, (client) => client("ReadSkillSources", {})),
      ),
    ),
  );
}

export class ReadMachineSkills extends Query.Service<ReadMachineSkills>()("Skills/machines", {
  ...options,
  args: { owner: Schema.String },
  success: OwnedMachineSkills,
}) {
  static readonly layer = this.toLayer(
    Effect.flatMap(OwnerClient, (api) =>
      stayRefused(({ owner }: { readonly owner: string }) =>
        api.request(owner, (client) => client("ReadMachineSkills", {})),
      ),
    ),
  );
}

export class ReadSkillVersion extends Query.Service<ReadSkillVersion>()("Skills/version", {
  args: { owner: Schema.String, version: VersionNumber },
  success: Schema.NullOr(SkillVersionContents),
  error: ClientError,
  staleTime: "Infinity",
}) {
  static readonly layer = this.toLayer(
    Effect.flatMap(OwnerClient, (api) =>
      stayRefused(({ owner, version }: { readonly owner: string; readonly version: number }) =>
        api.request(owner, (client) =>
          client("ReadSkillVersion", { version }).pipe(
            Effect.catchTag("InvalidAction", () => Effect.succeed(null)),
          ),
        ),
      ),
    ),
  );
}

export const refreshSkills = Command.make("Skills/refresh", {}, () =>
  Effect.all([
    ReadSkillSet.invalidate(),
    ReadSkillSources.invalidate(),
    ReadMachineSkills.invalidate(),
    ReadSkillVersion.invalidate(),
  ]).pipe(Effect.as(Component.noop)),
);
