import { DateTime } from "effect";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { dateOnly } from "#/ui/dateFormats.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";

import { fleetPullRequests } from "../../repositories/githubSummary.ts";
import { ShortList } from "../../repositories/panel/ShortList.ts";
import { FailureNotice } from "../connections/FailureNotice.ts";
import { actionsAccess } from "./actionsAccess.ts";
import { GithubMoves } from "./GithubMoves.ts";

import type { Fleet, Repository } from "@fleetfrog/protocol/domain/fleet";
import type {
  GithubOwner,
  GithubOwnerStatus,
  GithubStatus,
  IgnoredGithubOwnerChange,
} from "@fleetfrog/protocol/domain/github";

export const tokenButton = Html.ref("GithubToken", "button");
export const disconnectButton = Html.ref("DisconnectGithub", "button");

const countRepositories = (count: number) => plural(count, "repository", "repositories");

function describeOwner<M>(h: Html.H<M>, { owner, token, read, unreadable }: GithubOwnerStatus) {
  if (token === null) {
    return `Needs a token to read ${countRepositories(unreadable.length)}`;
  }

  if (token.rejected) {
    return h.span
      .class("text-danger")
      .children("GitHub rejected this token. Replace it to keep reading pull requests.");
  }

  const reads =
    read + unreadable.length === 0
      ? ["No repositories read yet"]
      : [
          `Reads ${countRepositories(read)} as `,
          h.span.attr("data-personal", "").children(token.login),
        ];

  return h.span.children(
    ...reads,
    token.expiresAt !== null &&
      ` · Token expires ${dateOnly.format(DateTime.toDate(token.expiresAt))}`,
    token.needsActions && h.span.class("block").children(actionsAccess(h, owner)),
  );
}

function ownerRow<M>(
  h: Html.H<M>,
  status: GithubOwnerStatus,
  saving: boolean,
  on: { readonly token: M; readonly disconnect: M; readonly ignore: M },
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
        token === null
          ? Button(h, {
              onPress: on.ignore,
              disabled: saving,
              focusableWhenDisabled: true,
            }).children("Ignore", h.span.class("sr-only").children(` ${owner}`))
          : Button(h, { onPress: on.disconnect })
              .ref(disconnectButton.at(owner))
              .children("Disconnect", about),
      ),
      ...(unreadable.length > 0 && {
        children: [
          token !== null &&
            h.p
              .class("mb-2 text-sm text-ink-muted")
              .children(
                `This token can't read ${countRepositories(unreadable.length)}. On GitHub, check its repository access, and that it isn't waiting for approval.`,
              ),
          ShortList(h, {
            key: owner,
            items: unreadable,
            total: unreadable.length,
            noun: "repository",
            pluralNoun: "repositories",
            movesFocus: true,
            render: (name) =>
              h.li
                .key(name)
                .attr("tabindex", "-1")
                .class("font-mono text-[0.8125rem] wrap-anywhere")
                .children(name),
          }),
        ],
      }),
    }),
  );
}

function ignoredOwners<M>(
  h: Html.H<M>,
  owners: ReadonlyArray<GithubOwner>,
  saving: boolean,
  onRestore: (owner: GithubOwner) => M,
) {
  return h.details
    .key("ignored")
    .class("border-t border-line")
    .children(
      h.summary
        .class("cursor-pointer px-5 py-4 text-sm font-medium")
        .children(`Ignored (${owners.length})`),
      h.p
        .class("px-5 text-sm text-ink-muted")
        .children("The hub doesn't read pull requests for these."),
      h.ul.children(
        owners.map((owner) =>
          h.li.key(owner).children(
            SettingsRow(h, {
              title: h.span.class("wrap-anywhere").children(owner),
              control: Button(h, {
                onPress: onRestore(owner),
                disabled: saving,
                focusableWhenDisabled: true,
              }).children("Stop ignoring", h.span.class("sr-only").children(` ${owner}`)),
            }),
          ),
        ),
      ),
    );
}

function openPullRequests<M>(h: Html.H<M>, repositories: ReadonlyArray<Repository>) {
  const pulls = fleetPullRequests(repositories);
  const total = pulls.length;
  const count = new Set(pulls.map(({ repository }) => repository.key)).size;

  return h.p.class("border-t border-line px-5 py-4 max-xs:px-3 text-sm").children(
    total === 0
      ? h.span.class("text-ink-muted").children("No open pull requests")
      : h.a
          .attr("href", AppRoute.Repositories.href({ search: { summary: true } }))
          .class("text-accent-text underline-offset-2 hover:underline")
          .children(`${plural(total, "open pull request")} in ${countRepositories(count)}`),
  );
}

export function GithubOwners<M>(
  h: Html.H<M>,
  {
    status: { owners, checkedAt, failure, ignored, moves },
    fleet,
    saving,
    onToken,
    onDisconnect,
    onChangeIgnored,
  }: {
    readonly status: GithubStatus;
    readonly fleet: Fleet | null;
    readonly onToken: (owner: GithubOwner) => M;
    readonly saving: boolean;
    readonly onDisconnect: (owner: GithubOwner) => M;
    readonly onChangeIgnored: (change: IgnoredGithubOwnerChange) => M;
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
      owners.length > 0 &&
        h.ul.children(
          owners.map((status) =>
            ownerRow(h, status, saving, {
              ignore: onChangeIgnored({ owner: status.owner, ignored: true }),
              token: onToken(status.owner),
              disconnect: onDisconnect(status.owner),
            }),
          ),
        ),
      moves.length > 0 && GithubMoves(h, moves, fleet),
      checkedAt !== null && fleet !== null && openPullRequests(h, fleet.repositories),
      ignored.length > 0 &&
        ignoredOwners(h, ignored, saving, (owner) => onChangeIgnored({ owner, ignored: false })),
    ],
  });
}
