import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

import { Context, Effect } from "effect";

interface ScryptCost {
  readonly N: number;
  readonly r: number;
  readonly p: number;
}

export const PasswordCost = Context.Reference<ScryptCost>("fleetfrog/PasswordCost", {
  defaultValue: () => ({ N: 2 ** 15, r: 8, p: 3 }),
});

const maxmem = 64 * 1024 * 1024;
const keyLength = 32;

function derive(password: string, salt: Buffer, { N, r, p }: ScryptCost) {
  return Effect.callback<Buffer>((resume) => {
    scrypt(password, salt, keyLength, { N, r, p, maxmem }, (error, key) =>
      resume(error === null ? Effect.succeed(key) : Effect.die(error)),
    );
  });
}

export const hashPassword = Effect.fnUntraced(function* (password: string) {
  const cost = yield* PasswordCost;
  const salt = randomBytes(16);
  const key = yield* derive(password, salt, cost);

  return ["scrypt", cost.N, cost.r, cost.p, salt.toString("base64"), key.toString("base64")].join(
    "$",
  );
});

const Stored = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+)$/;

export const checkPassword = Effect.fnUntraced(function* (check: {
  readonly password: string;
  readonly hash: string | null;
}) {
  if (check.hash === null) {
    yield* derive(check.password, randomBytes(16), yield* PasswordCost);

    return false;
  }

  const match = Stored.exec(check.hash);

  if (match === null) {
    return false;
  }

  const [, N = "", r = "", p = "", salt = "", key = ""] = match;
  const expected = Buffer.from(key, "base64");

  const actual = yield* derive(check.password, Buffer.from(salt, "base64"), {
    N: Number(N),
    r: Number(r),
    p: Number(p),
  });

  return actual.length === expected.length && timingSafeEqual(actual, expected);
});
