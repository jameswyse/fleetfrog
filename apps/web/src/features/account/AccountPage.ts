import { placeholder } from "#/app/placeholder.ts";
import { AppRoute } from "#/app/routes.ts";

import type { Html } from "effect/ui/html";

const AccountPlaceholder = placeholder("Account");

export function AccountPage<M>(h: Html.H<M>, route: AppRoute, owner: string | null) {
  return h.div(
    AccountPlaceholder(h, { props: { route } }),
    owner !== null &&
      h.a
        .attr("href", AppRoute.Groups.href())
        .class(
          "mx-4 inline-block py-1 text-sm font-medium text-accent-text hover:underline sm:mx-8",
        )
        .children("Manage groups"),
  );
}
