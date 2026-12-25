import { Option, Schema } from "effect";
import { assert, test } from "ubqtest";

import { ClientGrant } from "./clientGrants.ts";

test("a client's first revision and longest name can be listed without accepting invalid labels", () => {
  const reader = {
    id: "229c0eb8-7e11-4eaf-8044-84bf9759f7ab",
    revision: 1,
    access: "read",
    projects: ["bf208f85-0410-42a1-99c3-e21773814c61"],
    label: "A".repeat(100),
    historyRead: false,
    signedIn: null,
    lastUsedAt: null,
  } as const;

  const decode = Schema.decodeUnknownOption(ClientGrant);
  assert.deepEqual(Option.getOrNull(decode(reader)), reader);
  assert(Option.isNone(decode({ ...reader, revision: 0 })));

  for (const label of [" ", reader.label + "x", "A\0B", "A\ud800"]) {
    assert(Option.isNone(decode({ ...reader, label })));
  }
});
