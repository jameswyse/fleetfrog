import { assert, test } from "ubqtest";

import { withoutPlaceholder } from "./apps/sessionApps.ts";
import {
  sentFromThread,
  wrappedForDeepSeek,
  wrappedForGrok,
  wrappedRequest,
} from "./apps/testT3Prompts.ts";
import { readOpening } from "./sessionTitle.ts";

const titleOf = (...prompts: readonly string[]) => readOpening(prompts).title;

test("a title keeps what the person typed", () => {
  const typed = "Why does src/*/*.ts miss `pond.ts`, and is 2**3 + 4**5 right?";

  assert.equal(titleOf(typed), typed);
});

test("a title is the opening of the request, as whole sentences", () => {
  const titles = {
    "Drain the pond.": "Drain the pond",
    "Fix the pump. It leaks when the tank is full. Then write a test.":
      "Fix the pump. It leaks when the tank is full",
    "The pump in the north shed stops as soon as the tank fills. Find out why.":
      "The pump in the north shed stops as soon as the tank fills",
    "## Drain the pond\nStart with the north valve.": "Drain the pond",
    "Look at the [pump log](https://example.test/log) and\nexplain the gap":
      "Look at the pump log and explain the gap",
    "[$tidy](/skills/tidy/SKILL.md) the orchard notes": "$tidy the orchard notes",
    "Paint the **north** shed": "Paint the north shed",
    "Wait...": "Wait...",
    "Explain git add .": "Explain git add .",
    "# Context from my IDE setup:\n\n## Open tabs:\n- pond.ts\n\n## My request for Codex:\nDrain the pond":
      "Drain the pond",
    "<user_action>\n  <context>A review.</context>\n  <action>review</action>\n</user_action>":
      "Code review",
    '<t3_context>\n<thread id="1">Pump</thread>\n</t3_context>\n\n<user_query>\nDrain the pond\n</user_query>':
      "Drain the pond",
    "<pond_notes>\nFull.\n</pond_notes>\nDrain the pond": "Drain the pond",
    "<pond_notes>\nThe pond is full.\n</pond_notes>\n<task>\nDrain the pond\n</task>":
      "The pond is full",
    "Make it return Promise<void>\ninstead of void": "Make it return Promise<void> instead of void",
  };

  assert.deepEqual(
    Object.keys(titles).map((prompt) => titleOf(prompt)),
    Object.values(titles),
  );
});

test("a prompt that opens with a role is titled by the role and what follows it", () => {
  assert.equal(
    titleOf("You are the inspector for the pump in the north shed. Don't change any files."),
    "Inspector for the pump in the north shed",
  );
  assert.equal(
    titleOf("You are a gardener. Prune the apple trees along the north wall."),
    "Gardener. Prune the apple trees along the north wall",
  );
  assert.equal(titleOf("You are right about the pump"), "You are right about the pump");
});

test("a note an app puts before a prompt names who sent it and stays out of the title", () => {
  assert.deepEqual(readOpening([sentFromThread("shed-1", "Drain the pond"), "Thanks"]), {
    sender: "t3-code:shed-1",
    message: "Drain the pond",
    title: "Drain the pond",
  });
  assert.deepEqual(
    readOpening([
      '[T3 Code: the agent in T3 thread "shed-1" on linked environment "barn" sent this message, not the user.]\n\nDrain the pond',
    ]),
    { sender: "t3-code:shed-1", message: "Drain the pond", title: "Drain the pond" },
  );
  assert.deepEqual(
    readOpening([
      '[T3 Code: scheduled task "daily" sent this prompt, not the user typing in this chat.]\n\nFeed the fish',
    ]),
    { sender: null, message: null, title: "Feed the fish" },
  );
});

test("extra sentences in a T3 sender notice stay out of the request", () => {
  for (const extra of [
    'You are running on "Garden [shed]", not on that environment.',
    "This is a new notice. Another sentence follows.",
  ]) {
    const notice = `[T3 Code: the agent in T3 thread "mcp:launch:orchard" on linked environment "barn" sent this message, not the user. ${extra}]`;
    const request = `${notice}\n\nAct as the research sub-agent for this task.\n\nInspect the pump`;

    assert.deepEqual(readOpening([request]), {
      sender: "t3-code:mcp:launch:orchard",
      message: "Inspect the pump",
      title: "Inspect the pump",
    });
    assert.equal(readOpening([`Explain this notice:\n${request}`]).sender, null);
  }
});

test("instructions an app wraps around a request hide neither the request nor who sent it", () => {
  for (const wrap of [wrappedForDeepSeek, wrappedForGrok, wrappedRequest]) {
    assert.deepEqual(readOpening([wrap(sentFromThread("shed-1", "Drain the pond"))]), {
      sender: "t3-code:shed-1",
      message: "Drain the pond",
      title: "Drain the pond",
    });
    assert.deepEqual(readOpening([wrap("Feed the fish")]), {
      sender: null,
      message: null,
      title: "Feed the fish",
    });
    assert.equal(
      titleOf(wrap("Explain what </user_request> closes")),
      "Explain what </user_request> closes",
    );
  }
});

test("a T3 request can stand alone without any instructions", () => {
  const message = "Open the greenhouse";
  const sent = sentFromThread("mcp:launch:garden", message);

  assert.deepEqual(readOpening([`<user_request>\n${sent}\n</user_request>`]), {
    sender: "t3-code:mcp:launch:garden",
    message,
    title: message,
  });
});

test("a task handed over by an app is known to come from an agent, whoever it was", () => {
  assert.deepEqual(
    readOpening(["Act as the review sub-agent for this task.\n\nInspect the pump"]),
    { sender: "t3-code", message: null, title: "Inspect the pump" },
  );
  assert.deepEqual(
    readOpening([
      sentFromThread("shed-1", "Act as the review sub-agent for this task.\n\nInspect the pump"),
    ]),
    { sender: "t3-code:shed-1", message: "Inspect the pump", title: "Inspect the pump" },
  );
});

test("only the first prompt can say who started a session", () => {
  assert.deepEqual(readOpening(["Drain the pond", sentFromThread("shed-1", "Stop now")]), {
    sender: null,
    message: null,
    title: "Drain the pond",
  });
  assert.deepEqual(
    readOpening([`Explain this: ${sentFromThread("shed-1", "Drain the pond")}`]).sender,
    null,
  );
});

test("a first prompt without words of its own leaves the title to the next one", () => {
  assert.deepEqual(readOpening([sentFromThread("shed-1", "").trim(), "Drain the pond"]), {
    sender: "t3-code:shed-1",
    message: "",
    title: "Drain the pond",
  });
  assert.equal(titleOf(), null);
});

test("a long title ends after its last whole word and says it was shortened", () => {
  const words = "a".repeat(170);

  assert.equal(titleOf(`${words} reported now`), `${words} reported…`);
  assert.equal(titleOf(`${words} all reports`), `${words} all…`);
  assert.equal(titleOf(`See ${"🍐".repeat(180)}`), "See…");
  assert.equal(titleOf("x".repeat(181)), "x".repeat(179) + "…");
  assert.equal(titleOf("x".repeat(180)), "x".repeat(180));
});

test("only a placeholder is left out, however long the title is", () => {
  const long = `T3 Code ${"a".repeat(60_000)} pond`;

  assert.equal(withoutPlaceholder("T3 Code orchard-1a2b3c4d"), null);
  assert.equal(withoutPlaceholder("T3 Code 1a2b3c4d5e6f-orchard"), null);
  assert.equal(withoutPlaceholder("T3 Code orchard"), "T3 Code orchard");
  assert.equal(withoutPlaceholder("T3 Code 1a2b3c4d pond"), "T3 Code 1a2b3c4d pond");
  assert.equal(withoutPlaceholder(long), long);
});

test("T3 can change a note without it becoming the title or evidence of a sender", () => {
  const note = "[T3 Code: this task was transferred.]";
  assert.deepEqual(readOpening([wrappedRequest(note + "\n\nInspect the pump")]), {
    sender: null,
    message: null,
    title: "Inspect the pump",
  });
  assert.equal(titleOf(note), note);
});

test("brackets and literal tags in the person's own words stay in the title", () => {
  for (const text of [
    "[WIP] fix the login",
    "[ABC-123] fix the login",
    "<div> or <span>?",
    "Explain <user_request> here",
    "<user_request> is this a tag?",
  ]) {
    assert.equal(titleOf(text), text);
  }

  assert.equal(titleOf("[Pump](/pump) specs"), "Pump specs");
});
