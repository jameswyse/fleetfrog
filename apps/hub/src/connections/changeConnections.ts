import { Effect } from "effect";

import {
  GithubRejected,
  SandboxKeyRejected,
  TailscaleRejected,
} from "@fleetfrog/protocol/dashboard/rpcs";
import { GithubOwner } from "@fleetfrog/protocol/domain/github";
import { sandboxProviderNames, type SandboxProvider } from "@fleetfrog/protocol/domain/sandbox";

import { sameSecret } from "../auth/sameSecret.ts";
import { readAccount } from "../github/githubApi.ts";
import { GithubStore } from "../github/githubStore.ts";
import { HubConfig } from "../hubConfig.ts";
import { checkBoatKey } from "../sandboxes/boat/readBoat.ts";
import { checkExeDevToken } from "../sandboxes/exeDev/readExeDev.ts";
import { checkFlyToken } from "../sandboxes/fly/readFly.ts";
import { SandboxConnections } from "../sandboxes/sandboxConnections.ts";
import { checkClientSecret } from "../tailscale/tailscaleApi.ts";
import { TailscaleStore } from "../tailscale/tailscaleStore.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { RecordChange } from "../settings/changeSettings.ts";

const checks = { boat: checkBoatKey, exeDev: checkExeDevToken, fly: checkFlyToken };

const audited = {
  boat: { connected: { _tag: "BoatConnected" }, disconnected: { _tag: "BoatDisconnected" } },
  exeDev: { connected: { _tag: "ExeDevConnected" }, disconnected: { _tag: "ExeDevDisconnected" } },
  fly: { connected: { _tag: "FlyConnected" }, disconnected: { _tag: "FlyDisconnected" } },
} as const;

export const changeConnections = Effect.gen(function* () {
  const github = yield* GithubStore;
  const tailscale = yield* TailscaleStore;
  const sandboxes = yield* SandboxConnections;
  const { demo } = yield* HubConfig;

  return <R, E>(record: RecordChange<R, E>) => ({
    connectGithub: Effect.fn("Connections.connectGithub")(function* (
      user: UserId,
      chosen: GithubOwner | null,
      token: string,
    ) {
      if (demo) {
        return yield* new GithubRejected({ message: "The demo can't connect to GitHub." });
      }

      const { login, id } = yield* readAccount(token).pipe(
        Effect.mapError(({ message }) => new GithubRejected({ message })),
      );

      const owner = chosen ?? GithubOwner.make(login.toLowerCase());
      const connection = { owner, token, login, verified: { user, id } };

      return {
        save: github.save(
          (settings) => {
            const { connections, ignored } = settings ?? { connections: [], ignored: [] };

            return {
              connections: connections.some((saved) => saved.owner === owner)
                ? connections.map((saved) => (saved.owner === owner ? connection : saved))
                : [...connections, connection],
              ignored: ignored.filter((other) => other !== owner),
            };
          },
          Effect.fnUntraced(function* (previous) {
            const holder = previous?.connections.find(
              (saved) => saved.owner !== owner && sameSecret(saved.token, token),
            );

            if (holder) {
              return yield* new GithubRejected({
                message: `This token is already saved for ${holder.owner}. Create another one for ${owner}.`,
              });
            }

            return yield* record({
              _tag: "GithubConnected",
              login,
              owner,
              ...(previous?.connections.some((saved) => saved.owner === owner) && {
                replaced: true,
              }),
            });
          }),
        ),
      };
    }),
    disconnectGithub: (owner: GithubOwner) =>
      github.save(
        (settings) =>
          settings && {
            ...settings,
            connections: settings.connections.filter((saved) => saved.owner !== owner),
          },
        (previous) =>
          previous?.connections.some((saved) => saved.owner === owner)
            ? record({ _tag: "GithubDisconnected", owner })
            : Effect.void,
      ),
    connectTailscale: Effect.fn("Connections.connectTailscale")(function* (clientSecret: string) {
      if (demo) {
        return yield* new TailscaleRejected({ message: "The demo can't connect to Tailscale." });
      }

      yield* checkClientSecret(clientSecret).pipe(
        Effect.mapError(({ message }) => new TailscaleRejected({ message })),
      );

      return {
        save: tailscale.save(
          (settings) => ({ clientSecret, ignored: settings?.ignored ?? [] }),
          (previous) =>
            record({ _tag: "TailscaleConnected", ...(previous !== null && { replaced: true }) }),
        ),
      };
    }),
    disconnectTailscale: () =>
      tailscale.save(
        () => null,
        (previous) => (previous === null ? Effect.void : record({ _tag: "TailscaleDisconnected" })),
      ),
    connectSandboxes: Effect.fn("Connections.connectSandboxes")(function* (
      provider: SandboxProvider,
      key: string,
    ) {
      if (demo) {
        return yield* new SandboxKeyRejected({
          message: `The demo can't connect to ${sandboxProviderNames[provider]}.`,
        });
      }

      yield* checks[provider](key).pipe(
        Effect.mapError(({ message }) => new SandboxKeyRejected({ message })),
      );

      return {
        save: sandboxes[provider].store.save(
          () => ({ key }),
          (previous) =>
            record({
              ...audited[provider].connected,
              ...(previous !== null && { replaced: true }),
            }),
        ),
      };
    }),
    disconnectSandboxes: (provider: SandboxProvider) =>
      sandboxes[provider].store.save(
        () => null,
        (previous) => (previous === null ? Effect.void : record(audited[provider].disconnected)),
      ),
  });
});
