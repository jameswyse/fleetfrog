import { createHash } from "node:crypto";

import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import type { ProjectIconFile } from "@fleetfrog/protocol/agent/rpcs";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ media_type: Schema.String, data: Schema.Uint8Array })),
);

const imageTypes = new Set([
  "image/avif",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/svg+xml",
  "image/webp",
  "image/x-icon",
]);

const maximumIconBytes = 256 * 1024;

function checkedBytes(icon: ProjectIconFile) {
  const data = Buffer.from(icon.base64, "base64");

  return imageTypes.has(icon.mediaType) &&
    data.length > 0 &&
    data.length <= maximumIconBytes &&
    createHash("sha256").update(data).digest("hex") === icon.id
    ? data
    : null;
}

export class ProjectIconStore extends Context.Service<
  ProjectIconStore,
  {
    readonly replace: (report: {
      readonly machineId: MachineId;
      readonly icons: ReadonlyArray<ProjectIconFile>;
    }) => Effect.Effect<void>;
    readonly find: (
      id: string,
    ) => Effect.Effect<Option.Option<{ readonly mediaType: string; readonly data: Uint8Array }>>;
  }
>()("fleetfrog/ProjectIconStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      return {
        replace: Effect.fn("ProjectIconStore.replace")(
          function* ({ machineId, icons }) {
            yield* sql`select id from machines where id = ${machineId} for no key update`;
            yield* sql`delete from project_icons where machine_id = ${machineId}`;

            for (const icon of icons) {
              const data = checkedBytes(icon);

              if (data === null) {
                yield* Effect.logWarning("Ignored a project icon that doesn't check out").pipe(
                  Effect.annotateLogs({ machineId, icon: icon.id, mediaType: icon.mediaType }),
                );
              } else {
                yield* sql`insert into project_icons ${sql.insert({
                  machine_id: machineId,
                  id: icon.id,
                  media_type: icon.mediaType,
                  data,
                })} on conflict do nothing`;
              }
            }
          },
          sql.withTransaction,
          Effect.orDie,
        ),
        find: Effect.fn("ProjectIconStore.find")(
          (id) =>
            sql`select media_type, data from project_icons
              where id = ${id} limit 1`.pipe(
              Effect.flatMap(decodeRows),
              Effect.map(([row]) =>
                Option.map(Option.fromNullishOr(row), ({ media_type, data }) => ({
                  mediaType: media_type,
                  data,
                })),
              ),
            ),
          Effect.orDie,
        ),
      };
    }),
  );
}
