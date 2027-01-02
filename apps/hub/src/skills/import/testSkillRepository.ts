import { gzipSync } from "node:zlib";

import { packTar } from "modern-tar";

type TestFile =
  | string
  | { readonly link: string }
  | { readonly text: string; readonly executable: true }
  | { readonly special: true };

const encoder = new TextEncoder();

function entryOf(name: string, file: TestFile) {
  if (typeof file === "string") {
    return { header: { name, size: encoder.encode(file).length, mode: 0o644 }, body: file };
  }

  if ("link" in file) {
    return { header: { name, size: 0, type: "symlink" as const, linkname: file.link } };
  }

  return "special" in file
    ? { header: { name, size: 0, type: "fifo" as const } }
    : { header: { name, size: encoder.encode(file.text).length, mode: 0o755 }, body: file.text };
}

export async function archiveOf(files: Record<string, TestFile>) {
  const top = "orchard-tools-0a1b2c3";

  return gzipSync(
    await packTar([
      { header: { name: "pax_global_header", size: 0, type: "pax-global-header" } },
      { header: { name: `${top}/`, size: 0, type: "directory" } },
      ...Object.entries(files).map(([path, file]) => entryOf(`${top}/${path}`, file)),
    ]),
  );
}

export interface TestRepository {
  readonly token?: string;
  readonly movedFrom?: string;
  readonly branch?: string;
  readonly refs: Record<string, string>;
  readonly archives: Record<string, Uint8Array | Response>;
  readonly archiveHost?: string;
  readonly contents?: false;
}

export function testSkillRepositories(
  repositories: Record<string, TestRepository>,
  otherwise: typeof globalThis.fetch,
) {
  const requests: Array<{ readonly url: string; readonly token: string | null }> = [];
  const limited = { now: false };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const token = request.headers.get("authorization")?.replace("Bearer ", "") ?? null;

    const [, name, kind, rest] =
      /^\/repos\/([^/]+\/[^/]+)(?:\/(commits|tarball)\/(.+))?$/u.exec(url.pathname) ?? [];

    if (url.host === "codeload.github.com") {
      requests.push({ url: request.url, token });
      const [, path, commit] = /^\/(.+)\/legacy\.tar\.gz\/(.+)$/u.exec(url.pathname) ?? [];
      const archive = repositories[path ?? ""]?.archives[commit ?? ""];

      if (archive instanceof Response) {
        return archive;
      }

      return archive
        ? new Response(Uint8Array.from(archive), {
            headers: { "content-type": "application/x-gzip" },
          })
        : new Response(null, { status: 404 });
    }

    if (url.host !== "api.github.com" || name === undefined) {
      return otherwise(input, init);
    }

    requests.push({ url: request.url, token });

    if (limited.now) {
      return new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0" } });
    }

    const moved = Object.entries(repositories).find(([, { movedFrom }]) => movedFrom === name);

    if (moved) {
      return new Response(null, {
        status: 301,
        headers: { location: `https://api.github.com/repositories/1` },
      });
    }

    const [canonical, repository] =
      Object.entries(repositories).find(([path]) => path.toLowerCase() === name.toLowerCase()) ??
      [];

    const accepted = repository?.token === undefined ? [] : [repository.token];

    if (token !== null && !accepted.includes(token)) {
      return new Response(null, { status: 401 });
    }

    if (!canonical || !repository || (repository.token !== undefined && token === null)) {
      return new Response(null, { status: 404 });
    }

    if (kind === undefined) {
      return Response.json({
        full_name: canonical,
        default_branch: repository.branch ?? "main",
      });
    }

    if (repository.contents === false) {
      return Response.json(
        { message: "Resource not accessible by personal access token" },
        { status: 403 },
      );
    }

    const commit = repository.refs[decodeURIComponent(rest ?? "")];

    if (kind === "commits") {
      return commit
        ? new Response(commit)
        : Response.json({ message: "No commit found" }, { status: 422 });
    }

    return rest !== undefined && rest in repository.archives
      ? new Response(null, {
          status: 302,
          headers: {
            location: `https://${repository.archiveHost ?? "codeload.github.com"}/${canonical}/legacy.tar.gz/${rest}`,
          },
        })
      : new Response(null, { status: 404 });
  };

  return { fetch, requests, limited };
}
