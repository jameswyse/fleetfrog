import { DateTime, Schema } from "effect";
import { assert, test } from "ubqtest";

import { wrappedForDeepSeek, wrappedForGrok } from "../history/apps/testT3Prompts.ts";
import { conversationPrompt } from "../history/sessionSummary.ts";
import { mobileOffset, mobileZone } from "./mobileWork.ts";

test("the mobile reader finds the request before shortening a long prompt", () => {
  const request = "Drain the pond";
  const ide = "# Context from my IDE setup:\n" + "pond.ts\n".repeat(1500);

  for (const prompt of [
    ide + "## My request for Codex:\n" + request,
    wrappedForDeepSeek(request),
    wrappedForGrok(request),
  ]) {
    assert.equal(conversationPrompt(prompt).trim(), request);
  }
});

test("the mobile reader keeps tagged text in the user's message", () => {
  const body = "Explain this:\n<error_log>\nConnection closed\n</error_log>";
  assert.equal(conversationPrompt(body), body);
});

test("the mobile reader shows the command and arguments a person typed", () => {
  const body =
    "<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>the import</command-args>";

  assert.equal(conversationPrompt(body), "/review the import");
});

test("mobile usage accepts fixed offsets from phone settings", () => {
  for (const name of ["GMT+05:30", "GMT-0330", "Australia/Brisbane"]) {
    assert.equal(Schema.is(mobileZone)(name), true);
  }

  for (const name of ["Unknown", "GMT+24:00", "GMT-03:75"]) {
    assert.equal(Schema.is(mobileZone)(name), false);
  }
});

test("PostgreSQL uses the opposite offset sign to the phone", () => {
  const east = mobileOffset("GMT+05:30");
  const west = mobileOffset("GMT-0330");
  assert(east && west);
  assert.equal(east.postgres, "UTC-05:30");
  assert.equal(west.postgres, "UTC+03:30");
  const time = DateTime.makeUnsafe("2026-12-30T23:15:00Z");
  assert.equal(DateTime.formatIsoDate(DateTime.setZone(time, east.zone)), "2026-12-31");
  assert.equal(DateTime.formatIsoDate(DateTime.setZone(time, west.zone)), "2026-12-30");
});
