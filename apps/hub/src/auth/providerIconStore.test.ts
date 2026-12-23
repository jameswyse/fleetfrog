import { Effect, Layer, Option, SubscriptionRef } from "effect";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { iconType, ProviderIconStore } from "./providerIconStore.ts";

import type { ProviderIconSource } from "@fleetfrog/protocol/domain/user";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

test("reads the image type from its bytes and refuses anything else", () => {
  assert.equal(iconType(png), "image/png");
  assert.equal(iconType(new TextEncoder().encode(' <?xml version="1.0"?><svg/>')), "image/svg+xml");
  assert.equal(iconType(new TextEncoder().encode("<html><script>alert(1)</script>")), null);
  assert.equal(iconType(new Uint8Array(300 * 1024).fill(0x89)), null);
});

const storedIcon = (source: ProviderIconSource, byte: number) => ({
  mediaType: "image/png" as const,
  data: Uint8Array.of(byte),
  source,
});

const uploadedIcon = (byte: number) => storedIcon("uploaded", byte);

const TestIconStore = ProviderIconStore.layer.pipe(Layer.provide(TestDatabase));

test(
  "replaces and clears the stored icon",
  testEffect(() =>
    Effect.gen(function* () {
      const icons = yield* ProviderIconStore;

      yield* icons.replace(uploadedIcon(1));
      yield* icons.replace(uploadedIcon(2));

      const replacedId = (yield* SubscriptionRef.get(icons.current))?.id ?? "";

      assert.deepEqual(
        Option.getOrUndefined(yield* icons.find(replacedId))?.data,
        Uint8Array.of(2),
      );

      yield* icons.replace(null);

      assert.equal(yield* SubscriptionRef.get(icons.current), null);
      assert.equal(Option.isNone(yield* icons.find(replacedId)), true);
    }).pipe(Effect.provide(TestIconStore)),
  ),
);

test(
  "replaces the icon only while it is still the one the caller expected",
  testEffect(() =>
    Effect.gen(function* () {
      const icons = yield* ProviderIconStore;

      const storedBytes = (id: string) =>
        icons
          .find(id)
          .pipe(Effect.map(Option.match({ onNone: () => null, onSome: ({ data }) => data })));

      const beforeUpload = yield* SubscriptionRef.get(icons.current);

      yield* icons.replace(uploadedIcon(1));

      const uploaded = yield* SubscriptionRef.get(icons.current);

      yield* icons.replaceIfCurrent(beforeUpload, storedIcon("provider", 2));

      assert.deepEqual(yield* SubscriptionRef.get(icons.current), uploaded);
      assert.deepEqual(yield* storedBytes(uploaded?.id ?? ""), Uint8Array.of(1));

      yield* icons.replaceIfCurrent(uploaded, storedIcon("provider", 3));

      const replaced = yield* SubscriptionRef.get(icons.current);

      assert.equal(replaced?.source, "provider");
      assert.deepEqual(yield* storedBytes(replaced?.id ?? ""), Uint8Array.of(3));
    }).pipe(Effect.provide(TestIconStore)),
  ),
);
