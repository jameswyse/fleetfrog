import { DateTime, Schema } from "effect";
import { assert, test } from "ubqtest";

import { buildFleet } from "@fleetfrog/protocol/domain/buildFleet";
import { testFleet } from "@fleetfrog/protocol/domain/testFleet";

import { pullRequestPage } from "../github/pullRequestPage.ts";
import { wrappedForDeepSeek, wrappedForGrok } from "../history/apps/testT3Prompts.ts";
import { conversationPrompt } from "../history/sessionSummary.ts";
import { repositoryLabel } from "./mobileProjects.ts";
import { mobileOffset, mobileZone, partialPullRequests } from "./mobileWork.ts";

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

test("clearing a project repository title restores its label", () => {
  const key = "remote:github.com/orchard/pump";
  assert.equal(repositoryLabel(key, "", "pump"), "pump");
  assert.equal(repositoryLabel(key, "Controls", "pump"), "Controls");
  assert.equal(repositoryLabel(key, "", undefined), key);
});

test("a project without repositories has a complete count even without GitHub", () => {
  const page = pullRequestPage(
    buildFleet(testFleet()),
    { filter: "all", page: 0, machine: null, query: "", repositories: [] },
    null,
    null,
    {
      repositories: new Map(),
      checkedAt: null,
      tokenExpiries: [],
      rejected: [],
      failure: null,
      nearLimit: false,
    },
    DateTime.makeUnsafe("2026-01-02T00:00:00Z"),
    { demo: false, watched: true },
  );

  assert.equal(page.total, 0);
  assert.equal(partialPullRequests(page, []), false);
  assert.equal(partialPullRequests(page, null), true);
});
