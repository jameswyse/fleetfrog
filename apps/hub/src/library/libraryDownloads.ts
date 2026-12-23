import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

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
import { openVersion, VersionAddress } from "./versionFiles.ts";

const key = randomBytes(32);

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

const sign = (download: Download) =>
  createHmac("sha256", key).update(describeDownload(download)).digest("base64url");

function isSigned(download: Download & { readonly signature: string }) {
  const expected = Buffer.from(sign(download));
  const actual = Buffer.from(download.signature);

  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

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
  const [found] = yield* sql`select 1 from ${openVersion(sql, reader, { item, version })}`;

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
    address: `${libraryDownloadsPath}/${describeDownload(download)}/${sign(download)}`,
    expiresAt: DateTime.formatIso(expiresAt),
  };
}, transaction);

export const openDownload = Effect.fnUntraced(function* (address: unknown) {
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  const download = decodeDownload(address).pipe(Option.filter(isSigned));

  if (Option.isNone(download) || download.value.expires <= now) {
    return null;
  }

  const { grant, item, version } = download.value;
  const sql = yield* SqlClient.SqlClient;

  const [client] = yield* sql`select owner,coalesce(to_json(project_ids),'"all"'::json) as projects
    from project_grants where id=${grant} for share`.pipe(Effect.flatMap(decodeReaders));

  return client
    ? { reader: { ...client, trash: false } satisfies LibraryReader, version: { item, version } }
    : null;
});
