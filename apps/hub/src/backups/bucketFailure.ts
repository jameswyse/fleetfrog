import { Array, Option, Predicate, Schema } from "effect";

export class BucketFailure extends Schema.TaggedError<
  BucketFailure,
  { readonly brand: unique symbol }
>()("BucketFailure", { message: Schema.String, passing: Schema.Boolean }) {}

export interface BucketAddress {
  readonly host: string;
  readonly bucket: string;
}

interface Answer {
  readonly status: number;
  readonly code: string | null;
}

const passingStatuses = new Set([408, 429, 500, 502, 503, 504]);

const passingCodes = new Set(["InternalError", "RequestTimeout", "ServiceUnavailable", "SlowDown"]);

const fullCodes = new Set([
  "EntityTooLarge",
  "InsufficientCapacity",
  "InsufficientStorage",
  "QuotaExceeded",
  "ServiceQuotaExceededException",
  "StorageFull",
  "XMinioStorageFull",
]);

const isFull = (code: string | null) => code !== null && fullCodes.has(code);

function describeAnswer({ status, code }: Answer, { host, bucket }: BucketAddress) {
  if (status === 507 || isFull(code)) {
    return `There's no space left for the backup in ${bucket}.`;
  }

  if (code === null) {
    return `${host} answered with status ${status}, and it doesn't look like S3-compatible storage.`;
  }

  switch (code) {
    case "NoSuchBucket":
      return `There's no bucket named ${bucket} at ${host}.`;
    case "InvalidAccessKeyId":
      return `${host} doesn't know this access key ID.`;
    case "SignatureDoesNotMatch":
      return "The secret access key doesn't match the access key ID.";
    case "AccessDenied":
      return `${host} denied access to ${bucket}. Check the access key ID and secret, and that the key can read, write, list and delete objects in the bucket, and list and cancel unfinished uploads.`;
    case "RequestTimeTooSkewed":
      return "The hub's clock is wrong, so the storage service refused its requests.";
    case "AuthorizationHeaderMalformed":
    case "IllegalLocationConstraintException":
    case "PermanentRedirect":
    case "TemporaryRedirect":
      return `The bucket ${bucket} is in another region. Check the region and the endpoint.`;
    default:
      return `${host} refused with ${code} (status ${status}).`;
  }
}

export const refused = (answer: Answer, address: BucketAddress) =>
  new BucketFailure({
    message: describeAnswer(answer, address),
    passing:
      !isFull(answer.code) &&
      (passingStatuses.has(answer.status) || passingCodes.has(answer.code ?? "")),
  });

export const notStorage = ({ host }: BucketAddress) =>
  new BucketFailure({
    message: `${host} answered, but not like S3-compatible storage. Check that the endpoint is for its S3 API and not its console.`,
    passing: false,
  });

const errorCodes = (error: unknown): ReadonlyArray<string> =>
  Predicate.isObject(error)
    ? [
        ...("code" in error && Predicate.isString(error.code) ? [error.code] : []),
        ...("cause" in error ? errorCodes(error.cause) : []),
        ...("reason" in error ? errorCodes(error.reason) : []),
      ]
    : [];

const certificateCode = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY/u;

function describeConnection(code: string | null, host: string) {
  if (code === null) {
    return `The hub couldn't reach ${host}.`;
  }

  switch (code) {
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return `The hub couldn't find ${host}. Check the endpoint, and that the hub's server can look it up.`;
    case "ECONNREFUSED":
      return `Nothing answered at ${host}. Check the endpoint and its port.`;
    case "EPROTO":
      return `The hub couldn't start a secure connection to ${host}. If it doesn't use HTTPS, start the endpoint with http://.`;
    case "ECONNRESET":
    case "EPIPE":
      return `${host} dropped the connection.`;
    default:
      return certificateCode.test(code)
        ? `The hub doesn't trust the certificate of ${host} (${code}).`
        : `The hub couldn't reach ${host} (${code}).`;
  }
}

export const unreachable = (error: unknown, { host }: BucketAddress) =>
  new BucketFailure({
    message: describeConnection(Option.getOrNull(Array.head(errorCodes(error))), host),
    passing: true,
  });

export const tooSlow = ({ host }: BucketAddress) =>
  new BucketFailure({ message: `${host} took too long to answer.`, passing: true });
