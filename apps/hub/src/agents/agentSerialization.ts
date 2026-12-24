import { constants, zstdDecompressSync } from "node:zlib";

import { Predicate, Schema } from "effect";
import { RpcSerialization } from "effect/rpc";

export const decompressedMessageLimit = 2 * 1024 * 1024;

const unansweredLimit = 4 * decompressedMessageLimit;

const decompression = {
  maxOutputLength: decompressedMessageLimit,
  params: { [constants.ZSTD_d_windowLogMax]: Math.log2(decompressedMessageLimit) },
};

const decodeCompressed = Schema.decodeUnknownSync(
  Schema.Tuple([
    Schema.Struct({
      _tag: Schema.tag("Request"),
      id: Schema.Union([Schema.String, Schema.Finite]),
      discard: Schema.optionalKey(Schema.Literal(false)),
    }),
  ]),
);

export const agentSerialization = RpcSerialization.RpcSerialization.of({
  ...RpcSerialization.json,
  makeUnsafe: (options) => {
    const parser = RpcSerialization.json.makeUnsafe(options);
    const unanswered = new Map<unknown, number>();
    let unansweredBytes = 0;

    const decodeNew = (data: string | Uint8Array) => {
      const decoded = parser.decode(data);

      for (const message of decoded) {
        if (Predicate.hasProperty(message, "id") && unanswered.has(message.id)) {
          throw new Error("The agent reused the ID of a request that's still being answered.");
        }
      }

      return decoded;
    };

    return {
      decode: (data) => {
        if (!(data instanceof Uint8Array)) {
          return decodeNew(data);
        }

        const message = zstdDecompressSync(data, decompression);

        if (unansweredBytes + message.byteLength > unansweredLimit) {
          throw new RpcSerialization.MaxBufferSizeExceeded({ maxBufferSize: unansweredLimit });
        }

        const decoded = decodeNew(message);
        const [{ id }] = decodeCompressed(decoded);

        unanswered.set(id, message.byteLength);
        unansweredBytes += message.byteLength;

        return decoded;
      },
      encode: (response) => {
        if (Predicate.isTagged(response, "Exit") && Predicate.hasProperty(response, "requestId")) {
          unansweredBytes -= unanswered.get(response.requestId) ?? 0;
          unanswered.delete(response.requestId);
        }

        return parser.encode(response);
      },
    };
  },
});
