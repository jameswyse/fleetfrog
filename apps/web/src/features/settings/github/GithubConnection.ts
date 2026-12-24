import { plural } from "#/ui/plural.ts";
import { SettingsRow } from "#/ui/SettingsSection.ts";

import { ShortList } from "../../repositories/panel/ShortList.ts";
import { ConnectionStatus } from "../connections/ConnectionStatus.ts";
import { disconnectButton } from "../connections/disconnectButton.ts";

import type { Html } from "effect/ui/html";

import type { GithubStatus } from "@fleetfrog/protocol/domain/github";

const DisconnectGithub = disconnectButton({
  service: "GitHub",
  consequence:
    "The hub forgets the token, and people see only the pull requests that machines find. To stop the token working everywhere, delete it on GitHub too.",
  disconnect: (client) => client.DisconnectGithub(),
});

export function GithubConnection<M>(
  h: Html.H<M>,
  { login, checkedAt, failure, unreadable, onlyOwn }: GithubStatus,
) {
  return ConnectionStatus(h, {
    title: `Connected as ${login}`,
    reading: "Reading pull requests…",
    readAt: checkedAt,
    failure,
    disconnect: DisconnectGithub(h, { key: "disconnect", props: {} }),
    details: [
      unreadable.length > 0 &&
        SettingsRow(h, {
          title: `This token can't read ${plural(unreadable.length, "repository", "repositories")}`,
          description:
            "Give the token access on GitHub. Until then, only machines can find pull requests there.",
          children: [
            ShortList(h, {
              key: "unreadable",
              items: unreadable,
              total: unreadable.length,
              noun: "repositories",
              movesFocus: true,
              render: (name) =>
                h.li.key(name).class("font-mono text-[13px] wrap-anywhere").children(name),
            }),
          ],
        }),
      onlyOwn > 0 &&
        h.p
          .class("px-5 py-4 text-sm text-ink-muted")
          .children(
            `From ${plural(onlyOwn, "public repository", "public repositories")} where ${login} has read-only access, the hub adds only pull requests ${login} opened.`,
          ),
    ],
  });
}
