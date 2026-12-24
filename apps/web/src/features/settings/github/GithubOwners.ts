import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";

import { githubSummary } from "../../repositories/githubSummary.ts";
import { ShortList } from "../../repositories/panel/ShortList.ts";
import { FailureNotice } from "../connections/FailureNotice.ts";

import type { Repository } from "@fleetfrog/protocol/domain/fleet";
import type {
  GithubOwner,
  GithubOwnerStatus,
  GithubStatus,
} from "@fleetfrog/protocol/domain/github";

export const tokenButton = Html.ref("GithubToken", "button");
export const disconnectButton = Html.ref("DisconnectGithub", "button");

const countRepositories = (count: number) => plural(count, "repository", "repositories");

function describeOwner<M>(h: Html.H<M>, { token, read, unreadable }: GithubOwnerStatus) {
  if (token === null) {
    return `The hub needs a token to read ${countRepositories(unreadable.length)} here.`;
  }

  if (token.rejected) {
    return h.span
      .class("text-danger")
      .children("GitHub doesn't accept this token. It may have expired or been deleted.");
  }

  return read + unreadable.length === 0
    ? "No repositories read yet"
    : h.span.children(
        `Reads ${countRepositories(read)} as `,
        h.span.attr("data-personal", "").children(token.login),
      );
}

function ownerRow<M>(
  h: Html.H<M>,
  status: GithubOwnerStatus,
  on: { readonly token: M; readonly disconnect: M },
) {
  const { owner, token, unreadable } = status;
  const about = h.span.class("sr-only").children(` for ${owner}`);

  return h.li.key(owner).children(
    SettingsRow(h, {
      title: h.span.class("wrap-anywhere").children(owner),
      description: describeOwner(h, status),
      control: h.div.class("flex flex-wrap gap-2").children(
        Button(h, { onPress: on.token })
          .ref(tokenButton.at(owner))
          .children(token === null ? "Connect" : "Replace token", about),
        token !== null &&
          Button(h, { onPress: on.disconnect })
            .ref(disconnectButton.at(owner))
            .children("Disconnect", about),
      ),
      ...(unreadable.length > 0 && {
        children: [
          token !== null &&
            h.p
              .class("mb-2 text-sm text-ink-muted")
              .children(
                `This token can't read ${countRepositories(unreadable.length)}. On GitHub, check that it includes them and isn't waiting for approval.`,
              ),
          ShortList(h, {
            key: owner,
            items: unreadable,
            total: unreadable.length,
            noun: "repositories",
            movesFocus: true,
            render: (name) =>
              h.li
                .key(name)
                .attr("tabindex", "-1")
                .class("font-mono text-[13px] wrap-anywhere")
                .children(name),
          }),
        ],
      }),
    }),
  );
}

function openPullRequests<M>(h: Html.H<M>, repositories: ReadonlyArray<Repository>) {
  const counts = repositories.flatMap((repository) => {
    const { length } = githubSummary(repository).pullRequests;

    return length === 0 ? [] : [length];
  });

  const total = counts.reduce((sum, count) => sum + count, 0);

  return h.p.class("px-5 py-4 text-sm").children(
    total === 0
      ? h.span.class("text-ink-muted").children("No open pull requests")
      : h.a
          .attr("href", AppRoute.Repositories.href({ search: { summary: true } }))
          .class("text-accent-text underline-offset-2 hover:underline")
          .children(`${plural(total, "open pull request")} in ${countRepositories(counts.length)}`),
  );
}

export function GithubOwners<M>(
  h: Html.H<M>,
  {
    status: { owners, checkedAt, failure, onlyOwn },
    repositories,
    onToken,
    onDisconnect,
  }: {
    readonly status: GithubStatus;
    readonly repositories: ReadonlyArray<Repository> | null;
    readonly onToken: (owner: GithubOwner) => M;
    readonly onDisconnect: (owner: GithubOwner) => M;
  },
) {
  return SettingsSection(h, {
    title: "Repository owners",
    status: h.p
      .class("text-sm text-ink-muted")
      .children(
        checkedAt === null
          ? failure === null && !owners.some(({ token }) => token?.rejected)
            ? "Reading pull requests…"
            : "Nothing read yet"
          : ["Last read ", RelativeTime(h, { key: "read", props: { at: checkedAt } })],
      ),
    children: [
      FailureNotice(h, failure),
      h.ul.class("divide-y divide-line").children(
        owners.map((status) =>
          ownerRow(h, status, {
            token: onToken(status.owner),
            disconnect: onDisconnect(status.owner),
          }),
        ),
      ),
      onlyOwn > 0 &&
        h.p
          .class("px-5 py-4 text-sm text-ink-muted")
          .children(
            `For ${plural(onlyOwn, "public repository", "public repositories")} that the token's account can only read, the hub adds only the pull requests that account opened.`,
          ),
      checkedAt !== null && repositories !== null && openPullRequests(h, repositories),
    ],
  });
}
