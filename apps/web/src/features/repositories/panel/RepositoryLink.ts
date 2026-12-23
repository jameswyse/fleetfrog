import { gitHost } from "#/ui/gitHost.ts";
import { HostIcon } from "#/ui/Icon.ts";

import type { Html } from "effect/ui/html";

import type { RepositoryIdentity } from "@fleetfrog/protocol/domain/repositoryIdentity";

export function RepositoryLink<M>(
  h: Html.H<M>,
  { identity }: { readonly identity: RepositoryIdentity },
) {
  const host = gitHost(identity);

  if (identity._tag !== "Remote") {
    return h.span
      .class("inline-flex items-center gap-1.5")
      .children(HostIcon(h, host), "Local repository with no remote");
  }

  return h.a
    .attrs({
      href: `https://${identity.host}/${identity.path}`,
      target: "_blank",
      rel: "noreferrer",
      title: `${identity.host}/${identity.path}`,
    })
    .class(
      "inline-flex max-w-full items-center gap-1.5 text-accent-text underline-offset-2 pointer-coarse:-my-2 pointer-coarse:py-2 hover:underline",
    )
    .children(
      HostIcon(h, host),
      h.span.class("truncate").children(identity.path),
      h.span.class("sr-only").children(" on ", host.name, " (opens in a new tab)"),
    );
}
