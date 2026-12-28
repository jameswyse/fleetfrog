import { DateTime, Duration, Effect, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

import { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import { UserId } from "@fleetfrog/protocol/domain/user";
import {
  pageSandbox,
  SavedPage,
  savedPagesPath,
  type PageScripts,
} from "@fleetfrog/protocol/library/savedPage";

import { requestOrigin } from "../http/requestOrigin.ts";
import { PreferencesStore } from "../settings/preferencesStore.ts";
import { hasScripts, inertHtml } from "./inertHtml.ts";
import { clientReader } from "./libraryDownloads.ts";
import { withPageStorage } from "./pageStorageScript.ts";
import { readPageStorage } from "./savePageStorage.ts";
import { isSigned, sign } from "./signedAddress.ts";
import { readBytes, VersionAddress } from "./versionFiles.ts";

import type { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import type { LibraryVersion } from "@fleetfrog/protocol/library/libraryItem";

import type { LibraryReader } from "./libraryAccess.ts";
import type { VersionFile } from "./versionFiles.ts";

const pageLifetime = Duration.hours(1);

const PageHolder = Schema.Union([
  Schema.Struct({
    by: Schema.Literals(["person", "scripted"]),
    id: UserId,
    expires: Schema.FiniteFromString,
  }),
  Schema.Struct({
    by: Schema.Literal("client"),
    id: ClientGrant.fields.id,
    expires: Schema.FiniteFromString,
  }),
]);
export type PageHolder = typeof PageHolder.Type;

const decodeVersion = Schema.decodeUnknownOption(VersionAddress);
const decodeHolder = Schema.decodeUnknownOption(PageHolder);
const decodeSignature = Schema.decodeUnknownOption(Schema.Struct({ signature: Schema.String }));
const encodeSavedPage = HttpServerResponse.schemaJson(SavedPage);

export const savedPageRoute = `${savedPagesPath}/:item/:version/:by/:id/:expires/:signature/*`;

const describeAddress = ({ item, version }: LibraryVersion, { by, id, expires }: PageHolder) =>
  `${savedPagesPath}/${item}/${version}/${by}/${id}/${expires}`;

function pageFolder(version: LibraryVersion, holder: PageHolder) {
  const address = describeAddress(version, holder);

  return `${address}/${sign(address)}`;
}

export const callerHoldsPage = Effect.fnUntraced(function* (caller: CurrentCaller["Service"]) {
  const expires = DateTime.toEpochMillis(DateTime.addDuration(yield* DateTime.now, pageLifetime));

  return caller._tag === "Owner"
    ? ({ by: "person", id: caller.owner, expires } as const)
    : ({ by: "client", id: caller.id, expires } as const);
});

const scriptsFor = ({ by, id }: PageHolder) =>
  by === "client"
    ? Effect.succeed(false)
    : PreferencesStore.use((store) => store.get(id)).pipe(
        Effect.map(({ libraryScripts }) => libraryScripts),
      );

const personReader = Effect.fnUntraced(function* (id: UserId) {
  const sql = yield* SqlClient.SqlClient;
  const [person] = yield* sql`select 1 from users where id=${id}`;

  return person ? ({ owner: id, projects: "all", trash: true } satisfies LibraryReader) : null;
});

export const openSavedPage = Effect.fnUntraced(function* (address: unknown) {
  const now = DateTime.toEpochMillis(yield* DateTime.now);

  const asked = Option.all({
    version: decodeVersion(address),
    holder: decodeHolder(address),
    signed: decodeSignature(address),
  }).pipe(
    Option.filter(
      ({ version, holder, signed }) =>
        isSigned(describeAddress(version, holder), signed.signature) && holder.expires > now,
    ),
  );

  if (Option.isNone(asked)) {
    return null;
  }

  const { version, holder } = asked.value;
  const reader = yield* holder.by === "client" ? clientReader(holder.id) : personReader(holder.id);

  return reader && { reader, version, holder };
});

const readHtml = (file: VersionFile) =>
  readBytes(file, { start: 0, length: file.size }).pipe(
    Effect.map((bytes) => new TextDecoder().decode(bytes)),
  );

const sendsFetchMetadata = ({ headers }: HttpServerRequest.HttpServerRequest) =>
  headers["sec-fetch-dest"] !== undefined;

export const describeSavedPage = Effect.fnUntraced(function* (
  file: VersionFile,
  version: LibraryVersion,
  holder: PageHolder,
) {
  if (!sendsFetchMetadata(yield* HttpServerRequest.HttpServerRequest)) {
    return yield* encodeSavedPage(SavedPage.cases.NeedsHttps.make({}));
  }

  const scripts = (yield* scriptsFor(holder))
    ? "on"
    : hasScripts(yield* readHtml(file))
      ? "off"
      : "none";

  const path = file.path.split("/").map(encodeURIComponent).join("/");

  const preview =
    scripts === "on" && holder.by === "person" ? { ...holder, by: "scripted" as const } : holder;

  const address = `${pageFolder(version, preview)}/${path}`;

  return yield* encodeSavedPage(
    SavedPage.cases.Page.make({
      address,
      scripts,
      ...(preview.by === "scripted" && { storage: { item: version.item, owner: preview.id } }),
    }),
  );
});

function pagePolicy(folder: string, scripts: PageScripts) {
  const runs = scripts === "on";

  return [
    `sandbox ${pageSandbox(scripts)}`.trim(),
    "default-src 'none'",
    `style-src ${folder} 'unsafe-inline'`,
    `img-src ${folder} data:${runs ? " blob:" : ""}`,
    `font-src ${folder} data:`,
    `media-src ${folder} data:`,
    ...(runs
      ? [`script-src ${folder} 'unsafe-inline' 'unsafe-eval'`, `connect-src ${folder}`]
      : []),
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

export const renderSavedPage = Effect.fnUntraced(function* (
  file: VersionFile,
  version: LibraryVersion,
  holder: PageHolder,
) {
  const runsScripts = holder.by === "scripted" && (yield* scriptsFor(holder));
  const html = inertHtml(yield* readHtml(file), { runsScripts });

  const folder = requestOrigin(yield* HttpServerRequest.HttpServerRequest).pipe(
    Option.map((origin) => `${origin}${pageFolder(version, holder)}/`),
    Option.getOrElse(() => ""),
  );

  const page = runsScripts
    ? withPageStorage(html, version.item, yield* readPageStorage(holder.id, version.item))
    : html;

  return HttpServerResponse.text(page, {
    contentType: "text/html; charset=utf-8",
    headers: {
      "cache-control": "no-store",
      "content-security-policy": pagePolicy(folder, runsScripts ? "on" : "off"),
    },
  });
});

export const isShownInFrame = ({ headers }: HttpServerRequest.HttpServerRequest) =>
  headers["sec-fetch-dest"] === "iframe";
