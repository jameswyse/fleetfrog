import { createHash } from "node:crypto";

import { Context, Effect, Layer, Option, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { ProviderIconSource } from "@fleetfrog/protocol/domain/user";

import type { ProviderIcon } from "@fleetfrog/protocol/domain/user";

import type { StorageError } from "../persistence/storageFailure.ts";

export const maximumIconBytes = 256 * 1024;

const iconTypes = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
  "image/x-icon",
] as const;

const IconType = Schema.Literals(iconTypes);
type IconType = typeof IconType.Type;

const startsWith = (data: Uint8Array, bytes: ReadonlyArray<number>, at = 0) =>
  bytes.every((byte, i) => data[at + i] === byte);

export function iconType(data: Uint8Array): IconType | null {
  if (data.byteLength === 0 || data.byteLength > maximumIconBytes) {
    return null;
  }

  const text = new TextDecoder().decode(data.subarray(0, 512)).trimStart().toLowerCase();

  const found: ReadonlyArray<[boolean, IconType]> = [
    [startsWith(data, [0x89, 0x50, 0x4e, 0x47]), "image/png"],
    [startsWith(data, [0xff, 0xd8, 0xff]), "image/jpeg"],
    [
      startsWith(data, [0x52, 0x49, 0x46, 0x46]) && startsWith(data, [0x57, 0x45, 0x42, 0x50], 8),
      "image/webp",
    ],
    [startsWith(data, [0x47, 0x49, 0x46, 0x38]), "image/gif"],
    [startsWith(data, [0x00, 0x00, 0x01, 0x00]), "image/x-icon"],
    [
      text.startsWith("<svg") || (text.startsWith("<?xml") && text.includes("<svg")),
      "image/svg+xml",
    ],
  ];

  return found.find(([matches]) => matches)?.[1] ?? null;
}

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ hash: Schema.String, source: ProviderIconSource })),
);

const decodeData = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ media_type: IconType, data: Schema.Uint8Array })),
);

interface NewProviderIcon {
  readonly data: Uint8Array;
  readonly mediaType: IconType;
  readonly source: ProviderIconSource;
}

export class ProviderIconStore extends Context.Service<
  ProviderIconStore,
  {
    readonly current: SubscriptionRef.SubscriptionRef<ProviderIcon | null>;
    readonly find: (
      id: string,
    ) => Effect.Effect<
      Option.Option<{ readonly mediaType: IconType; readonly data: Uint8Array }>,
      StorageError
    >;
    readonly replace: (icon: NewProviderIcon | null) => Effect.Effect<void, StorageError>;
    readonly replaceIfCurrent: (
      expected: ProviderIcon | null,
      icon: NewProviderIcon | null,
    ) => Effect.Effect<void, StorageError>;
  }
>()("fleetfrog/ProviderIconStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const [stored] = yield* sql`select hash, source from provider_icon where id = 1`.pipe(
        Effect.flatMap(decodeRows),
      );

      const current = yield* SubscriptionRef.make<ProviderIcon | null>(
        stored === undefined ? null : { id: stored.hash, source: stored.source },
      );

      const save = Effect.fnUntraced(function* (icon: NewProviderIcon | null) {
        if (icon === null) {
          yield* sql`delete from provider_icon`;

          return null;
        }

        const hash = createHash("sha256").update(icon.data).digest("hex");

        yield* sql`insert into provider_icon ${sql.insert({
          id: 1,
          hash,
          media_type: icon.mediaType,
          source: icon.source,
          data: icon.data,
        })} on conflict (id) do update set
          hash = excluded.hash,
          media_type = excluded.media_type,
          source = excluded.source,
          data = excluded.data`;

        return { id: hash, source: icon.source } satisfies ProviderIcon;
      });

      return {
        current,
        find: Effect.fn("ProviderIconStore.find")((id) =>
          sql`select media_type, data from provider_icon where hash = ${id}`.pipe(
            Effect.flatMap(decodeData),
            Effect.map(([row]) =>
              Option.fromUndefinedOr(row).pipe(
                Option.map(({ media_type, data }) => ({ mediaType: media_type, data })),
              ),
            ),
          ),
        ),
        replace: Effect.fn("ProviderIconStore.replace")(
          (icon) => SubscriptionRef.updateEffect(current, () => save(icon)),
          Effect.uninterruptible,
        ),
        replaceIfCurrent: Effect.fn("ProviderIconStore.replaceIfCurrent")(
          (expected, icon) =>
            SubscriptionRef.updateSomeEffect(current, (latest) =>
              latest === expected
                ? save(icon).pipe(Effect.map(Option.some))
                : Effect.succeed(Option.none()),
            ),
          Effect.uninterruptible,
        ),
      };
    }),
  );
}
