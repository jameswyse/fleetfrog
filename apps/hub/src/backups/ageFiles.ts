import { Decrypter, Encrypter, generateIdentity, identityToRecipient } from "age-encryption";
import { Effect, Option, Schema, Stream } from "effect";

export class AgeFailure extends Schema.TaggedError<AgeFailure, { readonly brand: unique symbol }>()(
  "AgeFailure",
  {
    cause: Schema.Defect(),
  },
) {}

export const AgeKey = Schema.Struct({ secret: Schema.String, recipient: Schema.String });
export type AgeKey = typeof AgeKey.Type;

const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new AgeFailure({ cause }) });

const withRecipient = (secret: string) =>
  attempt(() => identityToRecipient(secret)).pipe(
    Effect.map((recipient): AgeKey => ({ secret, recipient })),
  );

export const createAgeKey = attempt(() => generateIdentity()).pipe(Effect.flatMap(withRecipient));

export const ageKeyIn = Effect.fnUntraced(function* (text: string) {
  const [secret] = /AGE-SECRET-KEY-(?:PQ-)?1[0-9A-Z]+/u.exec(text) ?? [];

  return secret === undefined
    ? Option.none<AgeKey>()
    : yield* withRecipient(secret).pipe(Effect.option);
});

const through = <E, R>(
  content: Stream.Stream<Uint8Array, E, R>,
  change: (source: ReadableStream<Uint8Array>) => Promise<ReadableStream<Uint8Array>>,
) =>
  Stream.toReadableStreamEffect(content).pipe(
    Effect.flatMap((source) => attempt(() => change(source))),
    Effect.map((changed) =>
      Stream.fromReadableStream({
        evaluate: () => changed,
        onError: (cause) => new AgeFailure({ cause }),
      }),
    ),
  );

export const encryptedTo =
  (recipient: string) =>
  <E, R>(content: Stream.Stream<Uint8Array, E, R>) =>
    through(content, (source) => {
      const encrypter = new Encrypter();
      encrypter.addRecipient(recipient);

      return encrypter.encrypt(source);
    });

export const decryptedWith =
  ({ secret }: AgeKey) =>
  <E, R>(content: Stream.Stream<Uint8Array, E, R>) =>
    through(content, (source) => {
      const decrypter = new Decrypter();
      decrypter.addIdentity(secret);

      return decrypter.decrypt(source);
    });
