import { DateTime, Effect, Random } from "effect";

import { digest } from "./demoWorld.ts";

import type { DemoWorld, SimRemote } from "./demoWorld.ts";

const maximumNewCommits = 4;
const newCommitChance = 0.4;

function pick<A>(items: ReadonlyArray<A>) {
  return Random.shuffle(items).pipe(Effect.map(([first]) => first));
}

function addCommit(remote: SimRemote, now: DateTime.Utc) {
  const subject = remote.spec.history[remote.history.length % remote.spec.history.length];

  remote.history.push({
    sha: digest(remote.spec.key, "live", String(remote.history.length)),
    subject: subject ?? "Update dependencies",
    committedAt: now,
  });
}

export const liven = Effect.fnUntraced(function* (world: DemoWorld) {
  const now = yield* DateTime.now;
  const roll = yield* Random.next;

  if (roll < newCommitChance) {
    const remote = yield* pick(
      [...world.remotes.values()].filter(
        ({ onGithub, history, initialLength }) =>
          onGithub && history.length < initialLength + maximumNewCommits,
      ),
    );

    if (remote !== undefined) {
      addCommit(remote, now);
    }
  }
});
