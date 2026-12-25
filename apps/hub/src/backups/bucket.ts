import { AwsV4Signer } from "aws4fetch";
import { Array, ByteSize, Duration, Effect, Option, Schedule, Stream } from "effect";
import {
  HttpBody,
  HttpClient,
  HttpClientRequest,
  type HttpClientError,
  type HttpClientResponse,
} from "effect/http";

import {
  BucketFailure,
  notStorage,
  refused,
  tooSlow,
  unreachable,
  type BucketAddress,
} from "./bucketFailure.ts";

import type { BackupSettings } from "@fleetfrog/protocol/domain/backup";

export type BucketLocation = Pick<
  BackupSettings,
  "endpoint" | "region" | "bucket" | "accessKeyId" | "secretAccessKey"
> & { readonly addressing: "path" | "host" };

interface Call {
  readonly method: "GET" | "PUT" | "POST" | "DELETE" | "HEAD";
  readonly key?: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: Uint8Array<ArrayBuffer>;
  readonly patience?: Duration.Input;
}

const smallestPart = 16 * 1024 * 1024;
const partsPlanned = 9000;
const slowestBytesPerSecond = 32 * 1024;
const largestAnswer = ByteSize.mebibytes(4);

const nothing = new Uint8Array();
const text = new TextEncoder();
const testFile = text.encode("FleetFrog can write here.\n");

const entities = new Map([
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&apos;", "'"],
  ["&amp;", "&"],
]);

const valuesOf = (xml: string, element: string) =>
  [...xml.matchAll(new RegExp(`<${RegExp.escape(element)}>([^<]*)</`, "gu"))].map(
    ([, value = ""]) =>
      value.replaceAll(/&(?:lt|gt|quot|apos|amp);/gu, (entity) => entities.get(entity) ?? entity),
  );

const errorCode = (xml: string) => {
  const [code = null] = valuesOf(xml, "Code");

  return code !== null && /^\w{1,80}$/u.test(code) ? code : null;
};

const untilItPasses = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.seconds(30))),
  ),
  Schedule.upTo({ duration: "10 minutes" }),
);

const persistently = <A, R>(effect: Effect.Effect<A, BucketFailure, R>) =>
  Effect.retry(effect, { schedule: untilItPasses, while: ({ passing }) => passing });

export const longestTransfer = (bytes: number) =>
  Duration.seconds(60 + bytes / slowestBytesPerSecond);

export function partSizeFor(expectedBytes: number) {
  return Math.max(smallestPart, Math.ceil(expectedBytes / partsPlanned));
}

interface Answered {
  readonly status: number;
  readonly answer: string;
}

export function openBucket(location: BucketLocation) {
  const endpoint = new URL(location.endpoint);
  const address: BucketAddress = { host: endpoint.host, bucket: location.bucket };
  const signingKeys = new Map<string, ArrayBuffer>();

  const urlOf = (key: string, query: Readonly<Record<string, string>>) => {
    const url = new URL(endpoint);

    if (location.addressing === "host") {
      url.hostname = `${location.bucket}.${endpoint.hostname}`;
      url.pathname = key;
    } else {
      url.pathname = key === "" ? location.bucket : `${location.bucket}/${key}`;
    }

    url.search = new URLSearchParams(query).toString();

    return url.href;
  };

  const execute = Effect.fnUntraced(function* ({
    method,
    key = "",
    query = {},
    body = nothing,
  }: Call) {
    const signed = yield* Effect.promise(async () => {
      const digest = await crypto.subtle.digest("SHA-256", body);

      return new AwsV4Signer({
        method,
        url: urlOf(key, query),
        headers: { "x-amz-content-sha256": Buffer.from(digest).toString("hex") },
        accessKeyId: location.accessKeyId,
        secretAccessKey: location.secretAccessKey,
        region: location.region,
        service: "s3",
        cache: signingKeys,
      }).sign();
    });

    const client = HttpClient.withScope(yield* HttpClient.HttpClient);

    return yield* client.execute(
      HttpClientRequest.make(method)(signed.url, {
        headers: signed.headers,
        body: method === "PUT" || method === "POST" ? HttpBody.uint8Array(body) : HttpBody.empty,
      }),
    );
  });

  const answerOf = ({ stream }: HttpClientResponse.HttpClientResponse) =>
    stream.pipe(
      Stream.limitBytes<HttpClientError.HttpClientError | BucketFailure, never>(largestAnswer, () =>
        Stream.fail(notStorage(address)),
      ),
      Stream.decodeText,
      Stream.mkString,
    );

  const send = Effect.fnUntraced(
    function* (sending: Call) {
      const response = yield* execute(sending);

      return {
        status: response.status,
        headers: response.headers,
        answer: yield* answerOf(response),
      };
    },
    Effect.scoped,
    Effect.catchTag("HttpClientError", (error) => Effect.fail(unreachable(error, address))),
    (sending, { patience = "15 seconds" }) =>
      Effect.timeoutOrElse(sending, {
        duration: patience,
        orElse: () => Effect.fail(tooSlow(address)),
      }),
  );

  const accept = Effect.fnUntraced(function* <Reply extends Answered>(reply: Reply) {
    if (reply.status < 200 || reply.status > 299) {
      return yield* refused({ status: reply.status, code: errorCode(reply.answer) }, address);
    }

    return reply;
  });

  const call = (request: Call) => send(request).pipe(Effect.flatMap(accept));

  const read = Effect.fnUntraced(function* (element: string, request: Call) {
    const { status, answer } = yield* call(request);

    if (answer.includes(`<${element}`)) {
      return answer;
    }

    const code = errorCode(answer);

    return yield* code === null ? notStorage(address) : refused({ status, code }, address);
  });

  const list = (prefix: string) =>
    Stream.paginate({}, (page: Readonly<Record<string, string>>) =>
      read("ListBucketResult", {
        method: "GET",
        query: { "list-type": "2", prefix, ...page },
      }).pipe(
        Effect.map((answer) => [
          valuesOf(answer, "Key"),
          Option.map(Array.head(valuesOf(answer, "NextContinuationToken")), (token) => ({
            "continuation-token": token,
          })),
        ]),
      ),
    ).pipe(Stream.runCollect);

  const download = Effect.fn("Bucket.download")(
    function* (key: string) {
      const response = yield* execute({ method: "GET", key });

      if (response.status !== 200) {
        const code = errorCode(yield* answerOf(response));

        return yield* refused({ status: response.status, code }, address);
      }

      return response.stream.pipe(
        Stream.catchTag("HttpClientError", (error) => Stream.fail(unreachable(error, address))),
        Stream.timeoutOrElse({
          duration: "1 minute",
          orElse: () => Stream.fail(tooSlow(address)),
        }),
      );
    },
    Effect.catchTag("HttpClientError", (error) => Effect.fail(unreachable(error, address))),
    Effect.timeoutOrElse({
      duration: "1 minute",
      orElse: () => Effect.fail(tooSlow(address)),
    }),
  );

  const remove = Effect.fnUntraced(function* (key: string) {
    const reply = yield* send({ method: "DELETE", key });

    if (reply.status !== 404) {
      yield* accept(reply);
    }
  });

  const abandonUploads = Effect.fn("Bucket.abandonUploads")(function* (key: string) {
    const answer = yield* read("ListMultipartUploadsResult", {
      method: "GET",
      query: { uploads: "", prefix: key },
    });

    const uploads = Array.zip(valuesOf(answer, "Key"), valuesOf(answer, "UploadId"));

    yield* Effect.forEach(
      uploads.filter(([name]) => name === key),
      ([, uploadId]) => call({ method: "DELETE", key, query: { uploadId } }),
      { discard: true },
    );
  });

  const sizeOf = Effect.fnUntraced(function* (key: string) {
    const { status, headers } = yield* send({ method: "HEAD", key });

    if (status === 404) {
      return null;
    }

    if (status !== 200) {
      return yield* refused({ status, code: status === 403 ? "AccessDenied" : null }, address);
    }

    return Number(headers["content-length"]);
  });

  const check = Effect.fn("Bucket.check")(function* (key: string) {
    yield* list(key);
    yield* abandonUploads(key);
    yield* call({ method: "PUT", key, body: testFile });
    const size = yield* sizeOf(key).pipe(Effect.result);
    yield* remove(key);

    yield* Effect.fromResult(size).pipe(
      Effect.filterOrFail(
        (reported) => reported === testFile.byteLength,
        () =>
          new BucketFailure({
            message: `${address.host} didn't report the size of a file that the hub saved there, so the hub couldn't check its backups.`,
            passing: false,
          }),
      ),
    );
  });

  const upload = Effect.fn("Bucket.upload")(function* <E, R>({
    key,
    content,
    expectedBytes,
    onSent,
  }: {
    readonly key: string;
    readonly content: Stream.Stream<Uint8Array, E, R>;
    readonly expectedBytes: number;
    readonly onSent: (bytes: number) => Effect.Effect<void>;
  }) {
    const part = new Uint8Array(partSizeFor(expectedBytes));
    const patience = longestTransfer(part.byteLength);
    const tags: string[] = [];
    let filled = 0;
    let sent = 0;

    const [uploadId = ""] = yield* read("InitiateMultipartUploadResult", {
      method: "POST",
      key,
      query: { uploads: "" },
    }).pipe(
      persistently,
      Effect.map((answer) => valuesOf(answer, "UploadId")),
    );

    const sendPart = Effect.gen(function* () {
      const { headers } = yield* call({
        method: "PUT",
        key,
        query: { partNumber: String(tags.length + 1), uploadId },
        body: part.subarray(0, filled),
        patience,
      }).pipe(persistently);

      tags.push(headers.etag ?? "");
      sent += filled;
      filled = 0;
      yield* onSent(sent);
    });

    yield* Stream.runForEach(
      content,
      Effect.fnUntraced(function* (chunk) {
        let rest = chunk;

        while (rest.byteLength > 0) {
          const taken = rest.subarray(0, part.byteLength - filled);
          part.set(taken, filled);
          filled += taken.byteLength;
          rest = rest.subarray(taken.byteLength);

          if (filled === part.byteLength) {
            yield* sendPart;
          }
        }
      }),
    );

    if (filled > 0) {
      yield* sendPart;
    }

    const parts = tags
      .map((tag, index) => `<Part><PartNumber>${index + 1}</PartNumber><ETag>${tag}</ETag></Part>`)
      .join("");

    const joined = yield* read("CompleteMultipartUploadResult", {
      method: "POST",
      key,
      query: { uploadId },
      body: text.encode(`<CompleteMultipartUpload>${parts}</CompleteMultipartUpload>`),
      patience: "1 hour",
    }).pipe(persistently, Effect.result);

    const stored = yield* sizeOf(key).pipe(persistently);

    if (stored === sent) {
      return sent;
    }

    yield* Effect.fromResult(joined);
    yield* remove(key).pipe(persistently);

    return yield* new BucketFailure({
      message: `${address.host} stored the backup with the wrong size.`,
      passing: false,
    });
  });

  return { list, download, remove, abandonUploads, check, upload };
}

export type Bucket = ReturnType<typeof openBucket>;

export const findBucket = Effect.fn("Bucket.find")(function* (
  settings: Omit<BucketLocation, "addressing">,
  testKey: string,
) {
  const reached = (addressing: BucketLocation["addressing"]) =>
    openBucket({ ...settings, addressing })
      .check(testKey)
      .pipe(Effect.as(addressing));

  return yield* reached("path").pipe(
    Effect.catchIf(
      ({ passing }) => !passing,
      (failure) => reached("host").pipe(Effect.mapError(() => failure)),
    ),
  );
});
