import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { approvalPage, receiptOf, waiting } from "../approvals/testApprovals.ts";
import { execute } from "../client/testInstallation.ts";
import { connect, reply } from "../client/testMcpClient.ts";
import { entry, skillsInstallation } from "./testSkills.ts";

import type { McpSchema } from "effect/ai";

const refusal = (result: McpSchema.CallToolResult) => {
  assert.equal(result.isError, true);
  const [content] = result.content;
  assert(content?.type === "text");

  return content.text;
};

const checksumIn = Schema.decodeUnknownSync(Schema.Struct({ checksum: Schema.String }));

const pageIn = Schema.decodeUnknownSync(
  Schema.Struct({
    content: Schema.Struct({ text: Schema.String, next: Schema.NullOr(Schema.Int) }),
  }),
);

const setup = (skillsEdit: boolean) =>
  Effect.gen(function* () {
    const client = yield* skillsInstallation;
    yield* client.allow(skillsEdit);
    const { call } = yield* connect(client.grant.env);

    const checksumOf = Effect.fnUntraced(function* (name: string) {
      return checksumIn(reply(yield* call("skills-show", { name }))).checksum;
    });

    return { ...client, call, checksumOf };
  });

test(
  "a client drafts a skill with the tools, and it's published once its person approves",
  liveEffect(() =>
    Effect.gen(function* () {
      const { call, checksumOf, mine, hub, cookie } = yield* setup(true);
      assert.match(reply(yield* call("skills-show")), { published: null, items: [] });

      const started = reply(yield* call("skills-write", { name: "graft", text: entry("graft") }));
      assert.match(started, { name: "graft", link: `${hub.url}/skills/draft` });
      assert.equal(started["checksum"], yield* checksumOf("graft"));

      assert.match(
        refusal(yield* call("skills-write", { name: "graft", text: entry("graft", "Again.") })),
        /skills-show/,
      );

      yield* call("skills-write", {
        name: "graft",
        checksum: yield* checksumOf("graft"),
        path: "scripts/cut.sh",
        text: "echo cut\n",
        executable: true,
      });

      assert.match(reply(yield* call("skills-show")), {
        draftChanges: 1,
        items: [{ name: "graft", state: "new in the draft", editedBy: "Workshop", files: 2 }],
      });
      assert.match(reply(yield* call("skills-show", { name: "graft" })), {
        files: [{ path: "SKILL.md" }, { path: "scripts/cut.sh", executable: true }],
        path: "SKILL.md",
        content: { text: entry("graft"), next: null },
      });
      assert.match(reply(yield* call("skills-show", { name: "graft", path: "scripts/cut.sh" })), {
        content: { text: "echo cut\n" },
      });
      assert.match(
        refusal(yield* call("skills-show", { name: "graft", path: "notes.md" })),
        /SKILL\.md, scripts\/cut\.sh/,
      );
      assert.match(refusal(yield* call("skills-show", { name: "prune" })), /prune/);

      yield* call("skills-remove", {
        name: "graft",
        checksum: yield* checksumOf("graft"),
        path: "scripts/cut.sh",
      });
      assert.match(reply(yield* call("skills-show", { name: "graft" })), {
        files: [{ path: "SKILL.md" }],
      });

      const asked = reply(yield* call("skills-publish"));
      assert.match(asked, { applied: "ApprovalRequested", result: { state: "Waiting" } });
      const { requestId } = yield* receiptOf(asked);
      assert.equal((yield* mine.read).published, null);
      const page = approvalPage(hub, cookie);
      yield* page.approve(requestId, waiting(yield* page.show(requestId)).revision);

      assert.match(reply(yield* call("skills-show")), {
        published: { version: 1 },
        draftChanges: 0,
        items: [{ name: "graft", state: "published" }],
      });

      yield* call("skills-write", {
        name: "graft",
        checksum: yield* checksumOf("graft"),
        text: entry("graft", "Bind it tightly."),
      });
      assert.match(reply(yield* call("skills-show", { name: "graft" })), {
        state: "edited in the draft",
        content: { text: /Bind it tightly\./ },
      });
      assert.match(reply(yield* call("skills-show", { name: "graft", version: 1 })), {
        state: "published",
        version: 1,
        content: { text: entry("graft") },
      });

      yield* call("skills-discard", { name: "graft", checksum: yield* checksumOf("graft") });
      assert.match(reply(yield* call("skills-show")), {
        draftChanges: 0,
        items: [{ state: "published" }],
      });

      yield* call("skills-remove", { name: "graft", checksum: yield* checksumOf("graft") });
      assert.match(reply(yield* call("skills-show")), {
        items: [{ name: "graft", state: "removed in the draft", checksum: null }],
      });
      assert.equal((yield* mine.read).published?.items.length, 1);
    }),
  ),
);

test(
  "a client reads the set without the permission, but can't change it or ask to publish",
  liveEffect(() =>
    Effect.gen(function* () {
      const { call, mine, hub, cookie } = yield* setup(false);
      yield* mine.edit("graft", {
        _tag: "ChangeFiles",
        write: [{ path: "SKILL.md", contents: new TextEncoder().encode(entry("graft")) }],
        remove: [],
      });
      const { checksum } = checksumIn(reply(yield* call("skills-show", { name: "graft" })));

      for (const [tool, input] of [
        ["skills-write", { name: "graft", checksum, text: entry("graft", "Changed.") }],
        ["skills-write", { name: "prune", text: entry("prune") }],
        ["skills-remove", { name: "graft", checksum }],
        ["skills-discard", { name: "graft", checksum }],
        ["skills-publish", {}],
      ] as const) {
        refusal(yield* call(tool, input));
      }

      assert.match(yield* mine.read, {
        draft: [{ name: "graft", item: { checksum }, editedBy: null }],
        requests: [],
      });

      const projectId = randomUUID();
      const { client } = yield* hub.grant(cookie, "edit");
      yield* execute(client, { _tag: "Create", name: "Other", projectId, commandId: randomUUID() });
      const narrow = yield* connect((yield* hub.grant(cookie, "read", [projectId])).env);
      refusal(yield* narrow.call("skills-show"));
    }),
  ),
);

test(
  "a client can only put text a person can read in the draft, by a tool or the RPC",
  liveEffect(() =>
    Effect.gen(function* () {
      const { call, checksumOf, agent, mine } = yield* setup(true);
      yield* call("skills-write", { name: "graft", text: entry("graft") });

      const put = (name: string, contents: Uint8Array, append = false) =>
        agent.edit(name, {
          _tag: "ChangeFiles",
          write: [{ path: "notes.md", contents, ...(append && { append }) }],
          remove: [],
        });

      const half = new TextEncoder().encode("é".repeat(250_000));

      for (const contents of [
        new TextEncoder().encode("echo one\0echo two\n"),
        Uint8Array.of(0xff, 0xfe, 0x41),
        new TextEncoder().encode("é".repeat(500_001)),
      ]) {
        assert.match(yield* Effect.flip(put("graft", contents)), {
          _tag: "InvalidAction",
          reason: /notes\.md must be text of up to 1 MB/,
        });
      }

      assert.match(
        refusal(
          yield* call("skills-write", {
            name: "graft",
            checksum: yield* checksumOf("graft"),
            path: "notes.md",
            text: "é".repeat(500_001),
          }),
        ),
        /must be text of up to 1 MB/,
      );

      yield* put("graft", half);
      yield* put("graft", half, true);
      assert.match(yield* Effect.flip(put("graft", new TextEncoder().encode("é"), true)), {
        _tag: "InvalidAction",
      });
      assert.match(yield* agent.text("graft", "notes.md"), /^é{500000}$/u);

      yield* mine.edit("graft", {
        _tag: "ChangeFiles",
        write: [{ path: "leaf.bin", contents: Uint8Array.of(0xff, 0, 1) }],
        remove: [],
      });
      assert.equal((yield* mine.read).draft[0]?.item?.files.length, 3);
    }),
  ),
);

test(
  "a page never ends inside a character",
  liveEffect(() =>
    Effect.gen(function* () {
      const { call, mine } = yield* setup(false);
      const text = `${"a".repeat(39_999)}🐸 and on`;

      yield* mine.edit("graft", {
        _tag: "ChangeFiles",
        write: [
          { path: "SKILL.md", contents: new TextEncoder().encode(entry("graft")) },
          { path: "notes.md", contents: new TextEncoder().encode(text) },
        ],
        remove: [],
      });

      const read = (offset: number) =>
        call("skills-show", { name: "graft", path: "notes.md", offset }).pipe(
          Effect.map((result) => pageIn(reply(result)).content),
        );

      const first = yield* read(0);
      assert.deepEqual(first, { text: "a".repeat(39_999), next: 39_999 });
      assert.equal((yield* read(39_999)).text, "🐸 and on");
      assert.equal((yield* read(40_000)).text, "\u{FFFD} and on");
    }),
  ),
);

test(
  "a long file is read a page at a time, and a file that isn't text is named without its contents",
  liveEffect(() =>
    Effect.gen(function* () {
      const { call, mine } = yield* setup(false);
      const long = entry("graft", "wood ".repeat(18_000));

      yield* mine.edit("graft", {
        _tag: "ChangeFiles",
        write: [
          { path: "SKILL.md", contents: new TextEncoder().encode(long) },
          { path: "assets/leaf.bin", contents: Uint8Array.of(0xff, 0xfe, 0, 1) },
        ],
        remove: [],
      });

      const pages = yield* Effect.forEach([0, 40_000, 80_000], (offset) =>
        call("skills-show", { name: "graft", offset }).pipe(
          Effect.map((result) => pageIn(reply(result)).content),
        ),
      );

      assert.deepEqual(
        pages.map(({ next }) => next),
        [40_000, 80_000, null],
      );
      assert.equal(pages.map(({ text }) => text).join(""), long);
      assert.match(reply(yield* call("skills-show", { name: "graft", path: "assets/leaf.bin" })), {
        content: null,
        reason: "NotText",
      });
    }),
  ),
);
