import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { approvalPage, receiptOf, waiting } from "../approvals/testApprovals.ts";
import { entry, skillsInstallation, write } from "./testSkills.ts";

const setup = Effect.gen(function* () {
  const client = yield* skillsInstallation;
  yield* client.allow(true);
  yield* client.agent.edit("graft", write({ "SKILL.md": entry("graft") }));
  yield* client.agent.edit("prune", write({ "SKILL.md": entry("prune") }));

  const ask = (...names: readonly string[]) => {
    const [first, ...others] = names;

    return client.agent
      .client("RequestSkillsPublish", first ? { names: [first, ...others] } : {})
      .pipe(Effect.flatMap(receiptOf));
  };

  return { ...client, ask, page: approvalPage(client.hub, client.cookie) };
});

test(
  "an agent's draft is published only once its person approves it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { ask, page, mine, agent, hub, cookie } = yield* setup;
      yield* mine.edit("graft", write({ "notes.md": "Mine" }));
      const { requestId } = yield* ask();
      const shown = waiting(yield* page.show(requestId));
      assert.match(shown, {
        action: "PublishSkills",
        name: "2 changes",
        problem: null,
        findings: {
          _tag: "PublishSkills",
          after: null,
          changes: [
            { name: "graft", before: null, editedBy: "Workshop" },
            { name: "prune", before: null, editedBy: "Workshop" },
          ],
        },
      });
      assert.equal((yield* mine.read).published, null);
      assert.match(yield* page.approve(requestId, shown.revision), { _tag: "Finished" });
      assert.match(yield* mine.read, {
        published: { number: 1, requestedBy: "Workshop" },
        draft: [],
      });
      yield* page.approve(requestId, shown.revision);
      assert.equal((yield* mine.read).versions.length, 1);
      assert.match(yield* agent.client("Actions", { area: "requests", target: requestId }), {
        current: [{ state: "Done" }],
      });
      const { entries } = yield* hub.readActivity(cookie, { filter: { kinds: ["Skills"] } });
      assert.equal(entries.length, 1);
    }),
  ),
);

test(
  "the person sees who is waiting for them to publish, and the client doesn't",
  liveEffect(() =>
    Effect.gen(function* () {
      const { ask, page, mine, agent, allow } = yield* setup;
      assert.deepEqual((yield* mine.read).requests, []);
      const { requestId } = yield* ask("prune");
      assert.match((yield* mine.read).requests, [
        { id: requestId, client: "Workshop", names: ["prune"] },
      ]);
      assert.deepEqual((yield* agent.read).requests, []);
      const again = yield* ask();
      assert.equal(again.requestId, requestId);
      assert.match((yield* mine.read).requests, [{ id: requestId, names: null }]);
      assert.equal((yield* mine.read).requests.length, 1);
      yield* allow(false);
      assert.deepEqual((yield* mine.read).requests, []);
      yield* allow(true);
      assert.equal((yield* mine.read).requests.length, 1);
      const shown = waiting(yield* page.show(requestId));
      yield* page.approve(requestId, shown.revision);
      assert.deepEqual((yield* mine.read).requests, []);
    }),
  ),
);

test(
  "an edit after the review needs another look before it's published",
  liveEffect(() =>
    Effect.gen(function* () {
      const { ask, page, mine, agent } = yield* setup;
      const { requestId } = yield* ask("prune");
      const shown = waiting(yield* page.show(requestId));
      assert.equal(shown.name, "prune");
      yield* agent.edit("prune", write({ "SKILL.md": entry("prune", "Changed since.") }));
      const again = waiting(yield* page.approve(requestId, shown.revision));
      assert.equal((yield* mine.read).published, null);
      assert(again.revision !== shown.revision);
      yield* page.approve(requestId, again.revision);
      const { published, draft } = yield* mine.read;
      assert.match(published?.items, [{ name: "prune" }]);
      assert.match(draft, [{ name: "graft" }]);
      assert.match(yield* mine.text("prune", "SKILL.md"), /Changed since\./);
    }),
  ),
);

test(
  "the person can leave out changes, but not all of them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { ask, page, mine, hub, cookie } = yield* setup;
      const { requestId: id } = yield* ask();
      const { revision } = waiting(yield* page.show(id));

      const approve = (...leaveOut: readonly string[]) =>
        hub.dashboard.Approve({ id, revision, leaveOut }, { headers: { cookie } });

      assert.match(yield* Effect.flip(approve("graft", "prune")), { _tag: "SettingRejected" });
      assert.equal((yield* mine.read).published, null);
      assert.match(yield* Effect.flip(approve("Graft")), { _tag: "SettingRejected" });
      assert.equal((yield* mine.read).published, null);
      yield* approve("graft");
      assert.match(yield* mine.read, {
        published: { items: [{ name: "prune" }] },
        draft: [{ name: "graft" }],
      });
    }),
  ),
);

test(
  "a request can't be approved once its changes or the client's permission are gone",
  liveEffect(() =>
    Effect.gen(function* () {
      const { ask, page, mine, allow, agent } = yield* setup;
      assert.match(yield* Effect.flip(agent.client("RequestSkillsPublish", { names: ["water"] })), {
        _tag: "InvalidAction",
        reason: /graft, prune/,
      });
      const { requestId } = yield* ask("prune");
      const shown = waiting(yield* page.show(requestId));
      yield* allow(false);
      assert.match(yield* page.approve(requestId, shown.revision), {
        _tag: "Waiting",
        findings: null,
        problem: /access/,
      });
      assert.equal((yield* Effect.flip(ask()))._tag, "Denied");
      yield* allow(true);
      yield* mine.edit("prune", { _tag: "DiscardChange" });
      assert.match(yield* page.approve(requestId, shown.revision), {
        _tag: "Waiting",
        problem: /draft/,
      });
      assert.equal((yield* mine.read).published, null);
    }),
  ),
);
