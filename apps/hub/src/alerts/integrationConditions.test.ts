import { DateTime, Duration } from "effect";
import { assert, test } from "ubqtest";

import { GithubOwner } from "@fleetfrog/protocol/domain/github";

import { rateLimited, tokenRejected, unavailable } from "../connections/connectionFailure.ts";
import { backupAnswers } from "./backupConditions.ts";
import { integrationAnswers } from "./integrationConditions.ts";

import type { ConnectionFailure } from "../connections/connectionFailure.ts";
import type { AlertAnswer } from "./alertAnswer.ts";
import type { ConnectedGithub } from "./integrationConditions.ts";

const now = DateTime.makeUnsafe("2027-01-10T00:00:00Z");

const noGithub: ConnectedGithub = {
  connections: [],
  readings: { rejected: [], tokenExpiries: [] },
};

const fly = (failure: ConnectionFailure | null, hasReading = true) =>
  integrationAnswers(
    [{ key: "fly", name: "Fly", secretName: "token", path: "/settings/fly", hasReading, failure }],
    noGithub,
    now,
  );

test("a refused secret alerts at once, an outage after an hour and a rate limit never", () => {
  assert.match(fly(tokenRejected("No")), [
    { title: "Fly refused the token", after: Duration.zero, path: "/settings/fly" },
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
      readings: { rejected: [], tokenExpiries: [], ...readings },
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

test("GitHub failing for every token is one alert, and for one token names its owner", () => {
  const everything = heldFor({
    answering: new Map([
      [orchard.token, false],
      [barn.token, false],
    ]),
  });

  assert.deepEqual(titles(everything), ["GitHub isn't working"]);
  assert.deepEqual(states(everything), {
    github: "holds",
    "github/orchard": "unknown",
    "github/barn": "unknown",
  });

  const one = heldFor({
    answering: new Map([
      [orchard.token, false],
      [barn.token, true],
    ]),
  });

  assert.deepEqual(titles(one), ["GitHub isn't working for orchard"]);
  assert.deepEqual(states(one), {
    github: "clear",
    "github/orchard": "holds",
    "github/barn": "clear",
  });
});

test("a refused token shows that GitHub answers, which ends an alert about all of GitHub", () => {
  const refused = heldFor({ answering: new Map([[barn.token, false]]), rejected: [orchard] });

  assert.deepEqual(states(refused), {
    github: "clear",
    "github/orchard": "holds",
    "github/barn": "holds",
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
