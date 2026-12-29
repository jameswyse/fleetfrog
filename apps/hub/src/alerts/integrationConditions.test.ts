import { DateTime, Duration } from "effect";
import { assert, test } from "ubqtest";

import { GithubOwner } from "@fleetfrog/protocol/domain/github";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { rateLimited, tokenRejected, unavailable } from "../connections/connectionFailure.ts";
import { backupAnswers } from "./backupConditions.ts";
import { integrationAnswers } from "./integrationConditions.ts";

import type { ConnectionFailure } from "../connections/connectionFailure.ts";
import type { AlertAnswer } from "./alertAnswer.ts";
import type { ConnectedGithub } from "./integrationConditions.ts";

const now = DateTime.makeUnsafe("2027-01-10T00:00:00Z");

const noGithub: ConnectedGithub = {
  connections: [],
  readings: { checkedAt: null, failure: null, rejected: [], tokenExpiries: [] },
};

const fly = (failure: ConnectionFailure | null, hasReading = true) =>
  integrationAnswers(
    [{ key: "fly", name: "Fly", secretName: "token", path: "/settings/fly", hasReading, failure }],
    noGithub,
    now,
  );

test("a refused secret alerts at once, an outage after an hour and a rate limit never", () => {
  assert.match(fly(tokenRejected("No")), [
    { title: "Fly refused the token", after: Duration.zero, fixPath: "/settings/fly" },
  ]);
  assert.match(fly(unavailable("Down")), [
    { title: "Fly isn't working", after: Duration.hours(1) },
  ]);
  assert.match(fly(rateLimited("Fly", Duration.minutes(1))), [{ state: "unknown" }]);
  assert.match(fly(null), [{ state: "clear" }]);
  assert.match(fly(null, false), [{ state: "unknown" }]);
});

const orchard = {
  owner: GithubOwner.make("orchard"),
  token: "github_pat_seed",
  login: "gardener",
};

const barn = { ...orchard, owner: GithubOwner.make("barn"), token: "github_pat_bee" };

const heldFor = (readings: Partial<ConnectedGithub["readings"]>) =>
  integrationAnswers(
    [],
    {
      connections: [orchard, barn],
      readings: { ...noGithub.readings, ...readings },
    },
    now,
  );

const titles = (answers: ReadonlyArray<AlertAnswer>) =>
  answers.flatMap((answer) => (answer.state === "holds" ? [answer.title] : []));

const states = (answers: ReadonlyArray<AlertAnswer>) =>
  Object.fromEntries(
    answers.flatMap(({ condition, subject, state }) =>
      condition === "integration-not-working" ? [[subject, state]] : [],
    ),
  );

test("GitHub failing is one alert, which ends only when every repo has been read again", () => {
  const failing = heldFor({ checkedAt: now, failure: unavailable("Down") });
  assert.deepEqual(titles(failing), ["GitHub isn't working"]);

  const pump = RepositoryKey.make("remote:github.com/orchard/pump");
  assert.match(states(heldFor({ checkedAt: now, misses: new Map([[pump, 1]]) })), {
    github: "unknown",
  });
  assert.match(states(heldFor({ checkedAt: now, misses: new Map() })), { github: "clear" });
  assert.match(states(heldFor({})), { github: "unknown" });
});

test("a refused token names its owner until GitHub accepts a token for them", () => {
  assert.deepEqual(titles(heldFor({ rejected: [orchard] })), [
    "GitHub refused the token for orchard",
  ]);

  const accounts = new Map([[barn.token, { id: "bee", readAt: now }]]);
  assert.match(states(heldFor({ accounts })), {
    "github/orchard": "unknown",
    "github/barn": "clear",
  });
});

test("a GitHub token alerts from two weeks before it expires, unless GitHub already refuses it", () => {
  const expiring = (days: number) => [
    { ...orchard, expiresAt: DateTime.add(now, { days }) },
    { ...barn, expiresAt: null },
  ];

  assert.deepEqual(titles(heldFor({ tokenExpiries: expiring(15) })), []);
  assert.deepEqual(titles(heldFor({ tokenExpiries: expiring(14) })), [
    "GitHub token for orchard expires soon",
  ]);
  assert.deepEqual(titles(heldFor({ tokenExpiries: expiring(3), rejected: [orchard] })), [
    "GitHub refused the token for orchard",
  ]);
});

test("each backup destination alerts on its last failure, and waits for a first backup", () => {
  const failed = { at: now, reason: "The bucket is full." };

  assert.match(
    backupAnswers([
      { destination: "bucket", progress: { failed, finished: null } },
      { destination: "folder", progress: { failed: null, finished: null } },
    ]),
    [
      {
        state: "holds",
        subject: "bucket",
        title: "Backup to the bucket failed",
        detail: "The bucket is full.",
        since: now,
      },
      { state: "unknown", subject: "folder" },
    ],
  );
});
