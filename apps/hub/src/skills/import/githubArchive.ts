import { Data, Effect, Redacted, Schema, Stream, SubscriptionRef } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import { createTarDecoder } from "modern-tar";

import { GitCommit } from "@fleetfrog/protocol/skills/skillImport";

import { requestService } from "../../connections/callService.ts";
import { deniedAccess } from "../../github/githubApi.ts";
import { GithubStore } from "../../github/githubStore.ts";
import { HubConfig } from "../../hubConfig.ts";
import { refuse } from "../skillItem.ts";

import type { Role, UserId } from "@fleetfrog/protocol/domain/user";

export interface ArchiveEntry {
  readonly path: string;
  readonly kind: "file" | "link" | "other";
  readonly size: number;
  readonly executable: boolean;
  readonly target: string | null;
  readonly data: Uint8Array | null;
}

export const maximumArchiveEntries = 50_000;
export const maximumArchiveBytes = 256 * 1024 * 1024;
export const maximumKeptBytes = 96 * 1024 * 1024;
const maximumPathBytes = 8 * 1024 * 1024;

type Excess = "entries" | "paths" | "bytes" | "kept";

class ArchiveTooLarge extends Data.TaggedError("ArchiveTooLarge")<{ readonly excess: Excess }> {}

class ArchiveUnreadable extends Data.TaggedError("ArchiveUnreadable") {}

const isSafe = (path: string) =>
  path !== "" && path.split("/").every((name) => name !== "" && name !== "." && name !== "..");

const kindOf = (type: string, path: string): ArchiveEntry["kind"] => {
  if (!isSafe(path)) {
    return "other";
  }

  return { file: "file" as const, symlink: "link" as const }[type] ?? "other";
};

export async function readTar(
  tar: ReadableStream<Uint8Array>,
  keep: (path: string, size: number) => boolean,
  stopped: { readonly signal?: AbortSignal } = {},
) {
  const reader = tar.pipeThrough(createTarDecoder(), stopped).getReader();
  const entries: ArchiveEntry[] = [];
  let records = 0;
  let named = 0;
  let kept = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      return entries;
    }

    const { name, size, mode = 0, type = "file", linkname } = value.header;

    if ((records += 1) > maximumArchiveEntries) {
      throw new ArchiveTooLarge({ excess: "entries" });
    }

    if ((named += name.length + (linkname?.length ?? 0)) > maximumPathBytes) {
      throw new ArchiveTooLarge({ excess: "paths" });
    }

    const path = name.split("/").slice(1).join("/").replace(/\/$/u, "");
    const wanted = type === "file" && isSafe(path) && keep(path, size);

    if (wanted && (kept += size) > maximumKeptBytes) {
      throw new ArchiveTooLarge({ excess: "kept" });
    }

    const data = wanted ? await new Response(value.body).bytes() : null;

    if (!wanted) {
      await value.body.pipeTo(new WritableStream(), stopped);
    }

    if (type === "directory" || type === "pax-global-header" || path === "") {
      continue;
    }

    entries.push({
      path,
      kind: kindOf(type, path),
      size,
      executable: (mode & 0o111) !== 0,
      target: type === "symlink" ? (linkname ?? null) : null,
      data,
    });
  }
}

async function readEntries(
  body: ReadableStream<Uint8Array>,
  keep: (path: string, size: number) => boolean,
  signal: AbortSignal,
) {
  let received = 0;

  const counted = new TransformStream<Uint8Array, Uint8Array<ArrayBuffer>>({
    transform(chunk, controller) {
      received += chunk.byteLength;

      if (received > maximumArchiveBytes) {
        controller.error(new ArchiveTooLarge({ excess: "bytes" }));
      } else {
        controller.enqueue(Uint8Array.from(chunk));
      }
    },
  });

  const finished = new AbortController();
  const stopped = { signal: AbortSignal.any([signal, finished.signal]) };

  try {
    return await readTar(
      body.pipeThrough(counted, stopped).pipeThrough(new DecompressionStream("gzip"), stopped),
      keep,
      stopped,
    );
  } finally {
    finished.abort();
  }
}

const tooLarge: Record<Excess, string> = {
  entries: `has over ${maximumArchiveEntries.toLocaleString("en")} files and folders, which is more than FleetFrog reads`,
  paths: "has file paths too long for FleetFrog to read",
  bytes: "is over 256 MiB to download, which is more than FleetFrog reads",
  kept: "has more to copy than FleetFrog can hold at once",
};

const giveUp = (duration: "20 seconds" | "2 minutes") =>
  Effect.timeoutOrElse({
    duration,
    orElse: () => refuse("GitHub took too long to answer. Try again later."),
  });

const api = (path: string) =>
  HttpClientRequest.get(`https://api.github.com${path}`).pipe(
    HttpClientRequest.setHeader("x-github-api-version", "2022-11-28"),
  );

const Repository = Schema.Struct({ full_name: Schema.String, default_branch: Schema.String });

const tokenFor = Effect.fnUntraced(function* (user: UserId, repository: string) {
  const owner = repository.split("/")[0]?.toLowerCase();
  const settings = yield* SubscriptionRef.get((yield* GithubStore).connection);

  return (
    settings?.connections.find(
      (connection) =>
        connection.owner.toLowerCase() === owner && connection.verified?.user === user,
    )?.token ?? null
  );
});

export interface Importer {
  readonly owner: UserId;
  readonly role: Role;
}

export const openRepository = Effect.fn("Skills.openRepository")(function* (
  { owner: user, role }: Importer,
  asked: string,
) {
  if ((yield* HubConfig).demo) {
    return yield* refuse("The demo can’t read from GitHub.");
  }

  const token = role === "admin" ? yield* tokenFor(user, asked) : null;
  const owner = asked.split("/")[0] ?? asked;

  const send = (request: HttpClientRequest.HttpClientRequest) =>
    requestService(
      "GitHub",
      token === null ? request : request.pipe(HttpClientRequest.bearerToken(Redacted.make(token))),
    ).pipe(
      Effect.catchTag("ConnectionFailure", ({ message }) => refuse(message)),
      giveUp("20 seconds"),
    );

  const refused = Effect.fnUntraced(function* (
    response: HttpClientResponse.HttpClientResponse,
    missing: string,
    sent = token,
  ) {
    const { status } = response;

    if (status === 401 && sent !== null) {
      return yield* refuse(
        `GitHub doesn’t accept the token saved for ${owner}. Replace it in Settings › GitHub, then try again.`,
      );
    }

    if (status === 403 && (yield* deniedAccess(response))) {
      return yield* refuse(
        sent === null
          ? "GitHub won’t share this repository’s files."
          : `GitHub won’t let the token saved for ${owner} read this repository’s files. Check that the token has read access to Contents and that its organisation has approved it.`,
      );
    }

    if (status === 403 || status === 429) {
      return yield* refuse(
        sent === null
          ? "GitHub limits how much a hub can read without a token. Try again later."
          : "GitHub is limiting how much the hub can read. Try again later.",
      );
    }

    return status === 404 || status === 422
      ? yield* refuse(missing)
      : yield* refuse(`GitHub couldn’t answer (status ${status}). Try again later.`);
  });

  const unreadable = refuse("GitHub’s answer couldn’t be read. Try again later.");

  const privateHelp =
    role === "admin"
      ? `To import from a private one, save a token for ${owner} in Settings › GitHub.`
      : "Only an admin can import from a private one.";

  const found = yield* send(api(`/repos/${asked}`).pipe(HttpClientRequest.acceptJson));

  if (found.status === 301) {
    return yield* refuse(`${asked} has moved on GitHub. Enter its new name.`);
  }

  if (found.status !== 200) {
    return yield* refused(
      found,
      token === null
        ? `GitHub has no public repository called ${asked}. ${privateHelp}`
        : `GitHub couldn’t find ${asked} with the token saved for ${owner}. Check the name, and that the token can read the repository’s contents.`,
    );
  }

  const { full_name: repository, default_branch: defaultBranch } =
    yield* HttpClientResponse.schemaBodyJson(Repository)(found).pipe(
      Effect.catch(() => unreadable),
      giveUp("20 seconds"),
    );

  const commitOf = Effect.fnUntraced(function* (ref: string) {
    const answer = yield* send(
      api(`/repos/${repository}/commits/${encodeURIComponent(ref)}`).pipe(
        HttpClientRequest.setHeader("accept", "application/vnd.github.sha"),
      ),
    );

    if (answer.status !== 200) {
      return yield* refused(answer, `${repository} has no branch, tag or commit called ${ref}.`);
    }

    const commit = (yield* answer.text.pipe(
      Effect.catch(() => unreadable),
      giveUp("20 seconds"),
    )).trim();

    return Schema.is(GitCommit)(commit) ? commit : yield* unreadable;
  });

  const read = Effect.fnUntraced(function* (
    commit: string,
    keep: (path: string, size: number) => boolean,
  ) {
    const redirect = yield* send(api(`/repos/${repository}/tarball/${commit}`));
    const location = redirect.headers["location"];

    if (redirect.status !== 302) {
      return yield* refused(redirect, `${repository} has no commit ${commit}.`);
    }

    if (!location?.startsWith("https://codeload.github.com/")) {
      return yield* unreadable;
    }

    const archive = yield* requestService("GitHub", HttpClientRequest.get(location)).pipe(
      Effect.catchTag("ConnectionFailure", ({ message }) => refuse(message)),
      giveUp("20 seconds"),
    );

    if (archive.status !== 200) {
      return yield* refused(archive, `${repository} has no commit ${commit}.`, null);
    }

    const body = Stream.toReadableStream(archive.stream);

    return yield* Effect.tryPromise({
      try: (signal) => readEntries(body, keep, signal),
      catch: (error) => (error instanceof ArchiveTooLarge ? error : new ArchiveUnreadable()),
    }).pipe(
      Effect.catchTags({
        ArchiveTooLarge: ({ excess }) => refuse(`${repository} ${tooLarge[excess]}.`),
        ArchiveUnreadable: () =>
          refuse(`GitHub’s copy of ${repository} couldn’t be read. Try again later.`),
      }),
    );
  }, giveUp("2 minutes"));

  return { repository, defaultBranch, commitOf, read };
});
