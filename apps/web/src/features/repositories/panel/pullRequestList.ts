import { GitPullRequest } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import type { Html } from "effect/ui/html";

import type { PullRequest } from "@fleetfrog/protocol/domain/checkout";

export function pullRequestList<M>(h: Html.H<M>, pullRequests: ReadonlyArray<PullRequest>) {
  return h.ul.class("space-y-1.5").children(
    pullRequests.map(({ number, url, title, branch, draft }) =>
      h.li.key(String(number)).children(
        h.a
          .attrs({ href: url, target: "_blank", rel: "noreferrer" })
          .class(
            "flex items-start gap-2 rounded-lg bg-canvas px-2.5 py-2 text-sm text-accent-text hover:underline",
          )
          .children(
            Icon(h, GitPullRequest, "mt-0.5"),
            h.span
              .class("min-w-0 flex-1")
              .children(
                `#${number} ${title}`,
                h.span
                  .class("block font-mono text-xs wrap-break-word text-ink-muted")
                  .children(branch, draft && " · draft"),
              ),
            h.span.class("sr-only").children(" (opens in a new tab)"),
          ),
      ),
    ),
  );
}
