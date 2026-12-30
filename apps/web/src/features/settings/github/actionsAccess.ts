import type { Html } from "effect/ui/html";

export function actionsAccess<M>(h: Html.H<M>, owner: string) {
  return h.span.children(
    "To see GitHub Actions results, give the ",
    h.a
      .attrs({
        href: "https://github.com/settings/personal-access-tokens",
        target: "_blank",
        rel: "noreferrer",
      })
      .class("text-accent-text underline underline-offset-2")
      .children(owner + " token"),
    " read access to Actions.",
  );
}
