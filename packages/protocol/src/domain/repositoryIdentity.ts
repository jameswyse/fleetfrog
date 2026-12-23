import { Effect, Option, Schema, SchemaGetter, SchemaIssue } from "effect";

export const RepositoryIdentity = Schema.TaggedUnion({
  Remote: {
    host: Schema.String,
    path: Schema.String,
  },
  RootCommit: { sha: Schema.String },
});
export type RepositoryIdentity = typeof RepositoryIdentity.Type;

export const RepositoryKey = Schema.String.pipe(Schema.brand("RepositoryKey"));
export type RepositoryKey = typeof RepositoryKey.Type;

export function repositoryKey(identity: RepositoryIdentity): RepositoryKey {
  return RepositoryIdentity.match(identity, {
    Remote: ({ host, path }) => RepositoryKey.make(`remote:${host}/${path}`),
    RootCommit: ({ sha }) => RepositoryKey.make(`root:${sha}`),
  });
}

const remoteForms =
  "a Git remote with its host, such as https://github.com/acme/shop.git, git@github.com:acme/shop.git or github.com/acme/shop";

const scpLikeRemote = /^(?:[^@/]+@)?(?<host>[^:/]+):(?!\/)(?<path>.+)$/u;
const parseUrl = Option.liftThrowable((text: string) => new URL(text));
const decodePath = Option.liftThrowable(decodeURIComponent);

function remoteAddress(remote: string) {
  const url = remote.includes("://") ? parseUrl(remote) : Option.none();

  if (Option.isSome(url)) {
    const { protocol, hostname, pathname } = url.value;

    return protocol === "file:" || hostname === ""
      ? Option.none()
      : Option.map(decodePath(pathname), (path) => ({ host: hostname, path }));
  }

  const { host, path } = scpLikeRemote.exec(remote)?.groups ?? {};

  return host === undefined || path === undefined ? Option.none() : Option.some({ host, path });
}

export function remoteKey(remote: string) {
  return remoteAddress(remote.trim()).pipe(
    Option.map(({ host, path }) => ({
      host: host.toLowerCase(),
      path: path
        .replace(/\.git\/?$/u, "")
        .replace(/^\/+|\/+$/gu, "")
        .toLowerCase(),
    })),
    Option.filter(({ path }) => path !== ""),
    Option.map((address) => repositoryKey(RepositoryIdentity.cases.Remote.make(address))),
  );
}

const listedKey = /^(?:remote|root):./u;
const hostAndPath = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\/./iu;

function keyFromClue(clue: string) {
  const remote = clue.trim();

  if (listedKey.test(remote)) {
    return Option.some(RepositoryKey.make(remote));
  }

  return remoteKey(hostAndPath.test(remote) ? `https://${remote}` : remote);
}

export const RepositoryKeyFromRemote = Schema.String.pipe(
  Schema.decodeTo(RepositoryKey, {
    decode: SchemaGetter.transformEffect((remote, options) =>
      Effect.fromOption(
        keyFromClue(remote),
        () => new SchemaIssue.InvalidValue({ expected: remoteForms }, "[remote]", options),
      ),
    ),
    encode: SchemaGetter.forbidden(() => "A repository key can't become a remote URL"),
  }),
);
