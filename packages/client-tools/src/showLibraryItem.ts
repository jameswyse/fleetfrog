import { Effect, Struct } from "effect";
import { McpSchema, McpServer } from "effect/ai";

import { LibraryTreeRead } from "@fleetfrog/protocol/library/libraryEntries";
import { LibraryRead } from "@fleetfrog/protocol/library/libraryItem";
import {
  showFilesTool,
  showTool,
  ShownFile,
  ShownFiles,
  ShownItem,
} from "@fleetfrog/protocol/library/shownItem";

import { invalid } from "./clientFailure.ts";
import { itemPageHtml } from "./itemPageHtml.ts";
import { describeArchived, libraryLink } from "./legacyLibrary.ts";
import { answeringOperation, requestResult, typedOperation } from "./operation.ts";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";

import type { Connection } from "./operation.ts";

const mostFilesShown = 100;

const page = { resourceUri: "ui://fleetfrog/library-item", mimeType: "text/html;profile=mcp-app" };

const fileFields = Struct.keys(ShownFile.fields);

const openItem = Effect.fnUntraced(function* (
  client: Client,
  input: LibraryRead["Item"],
  origin: string,
) {
  const found = yield* client("LibraryItem", input).pipe(requestResult);
  const { item, title, shown, versions } = found;
  const { version, files } = shown;
  const lead = files.find(({ path }) => path === shown.lead.path) ?? files[0];
  const { kind } = versions.find((saved) => saved.version === version) ?? versions[0];

  const { address } = yield* client("ShowFromLibrary", { item, version }).pipe(requestResult);

  return {
    visible: {
      item,
      title,
      ...describeArchived(origin, found.archived),
      version,
      kind,
      link: libraryLink(origin, item, input.version),
    } satisfies ShownItem,
    opened: {
      address: origin + address,
      lead: Struct.pick(lead, fileFields),
      files: files
        .filter((file, index) => index < mostFilesShown || file === lead)
        .map((file) => Struct.pick(file, fileFields)),
      fileCount: files.length,
    } satisfies ShownFiles,
  };
});

const display = Effect.fnUntraced(function* (
  client: Client,
  input: LibraryRead["Item"],
  origin: string,
) {
  const { visible, opened } = yield* openItem(client, input, origin);

  return { value: visible, image: null, shownFiles: opened };
});

export const previousDisplay = answeringOperation(
  showTool,
  "read",
  [],
  "",
  LibraryRead.Item,
  display,
);

export const showOperations = [
  {
    ...answeringOperation(
      showTool,
      "read",
      [],
      "Show a file or kept folder in chat. Also give the person its link. Use library-show to read it yourself.",
      LibraryTreeRead.Entry,
      Effect.fnUntraced(function* (client, { id, ...options }, origin) {
        const answer = yield* display(client, { item: id, ...options }, origin).pipe(
          Effect.catchTag("LibraryItemMissing", () =>
            invalid([
              {
                argument: "id",
                message:
                  "Choose an available file or folder kept together. Use library-search with in to list an ordinary folder.",
              },
            ]),
          ),
        );

        return { ...answer, value: { ...answer.value, id } };
      }),
    ),
    output: ShownItem,
    ui: { resourceUri: page.resourceUri },
  },
  {
    ...typedOperation(
      showFilesTool,
      "Only the page that library-display opens needs this. It returns a private address for the files the page shows. To get files yourself, call library-download.",
      LibraryRead.Item,
      ShownFiles,
      (client, input, origin) =>
        openItem(client, input, origin).pipe(Effect.map(({ opened }) => opened)),
    ),
    ui: { resourceUri: page.resourceUri, visibility: ["app"] },
  },
] as const;

export const itemPage = <E, R>(connection: Effect.Effect<Connection, E, R>) =>
  McpServer.resource({
    uri: page.resourceUri,
    name: "Library item",
    mimeType: page.mimeType,
    content: connection.pipe(
      Effect.map(({ origin }) =>
        McpSchema.ReadResourceResult.make({
          contents: [
            {
              uri: page.resourceUri,
              mimeType: page.mimeType,
              text: itemPageHtml(origin),
              _meta: {
                ui: {
                  csp: {
                    resourceDomains: [origin],
                    connectDomains: [origin],
                    frameDomains: [origin],
                  },
                  prefersBorder: true,
                },
              },
            },
          ],
        }),
      ),
    ),
  });
