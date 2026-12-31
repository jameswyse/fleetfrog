import { DateTime, Effect, Option, Schema, type Duration } from "effect";
import { SqlClient } from "effect/sql";

import { ClientGrant, ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import { CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";
import {
  libraryDownloadsPath,
  LibraryVersionMissing,
  type LibraryVersion,
} from "@fleetfrog/protocol/library/libraryItem";

import { transaction } from "../persistence/transaction.ts";
import { libraryReader, type LibraryReader } from "./libraryAccess.ts";
import { isSigned, sign } from "./signedAddress.ts";
import { openVersion, VersionAddress } from "./versionFiles.ts";

const decodeDownload = Schema.decodeUnknownOption(
  Schema.Struct({
    ...VersionAddress.fields,
    grant: ClientGrant.fields.id,
    expires: Schema.FiniteFromString,
    signature: Schema.String,
  }),
);

export const downloadRoute = `${libraryDownloadsPath}/:item/:version/:grant/:expires/:signature/*`;

const decodeReaders = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ owner: UserId, projects: ProjectSelection })),
);

interface Download extends LibraryVersion {
  readonly grant: string;
  readonly expires: number;
}

const describeDownload = ({ item, version, grant, expires }: Download) =>
  [item, version, grant, expires].join("/");

export const startDownload = Effect.fn("Library.startDownload")(function* (
  { item, version }: LibraryVersion,
  lifetime: Duration.Input,
) {
  const caller = yield* CurrentCaller;

  if (caller._tag !== "Grant") {
    return yield* new Denied();
  }

  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`${openVersion(sql, reader, { item, version })}
    select 1 from opened`;

  if (!found) {
    return yield* new LibraryVersionMissing();
  }

  const expiresAt = DateTime.addDuration(yield* DateTime.now, lifetime);

  const download = {
    item,
    version,
    grant: caller.id,
    expires: DateTime.toEpochMillis(expiresAt),
  };

  return {
    address: `${libraryDownloadsPath}/${describeDownload(download)}/${sign(describeDownload(download))}`,
    expiresAt: DateTime.formatIso(expiresAt),
  };
}, transaction);

export const clientReader = Effect.fnUntraced(function* (grant: string) {
  const sql = yield* SqlClient.SqlClient;

  const [client] = yield* sql`select owner,coalesce(to_json(project_ids),'"all"'::json) as projects
    from project_grants where id=${grant} for share`.pipe(Effect.flatMap(decodeReaders));

  return client ? ({ ...client, trash: false } satisfies LibraryReader) : null;
});

export const openDownload = Effect.fnUntraced(function* (address: unknown) {
  const now = DateTime.toEpochMillis(yield* DateTime.now);

  const download = decodeDownload(address).pipe(
    Option.filter((asked) => isSigned(describeDownload(asked), asked.signature)),
  );

  if (Option.isNone(download) || download.value.expires <= now) {
    return null;
  }

  const { grant, item, version, expires } = download.value;
  const reader = yield* clientReader(grant);

  return (
    reader && {
      reader,
      version: { item, version },
      holder: { by: "client", id: grant, expires } as const,
    }
  );
});
