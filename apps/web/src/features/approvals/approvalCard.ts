import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { FrogMark } from "#/ui/Logo.ts";

import { linkClass } from "./findingsView.ts";

import type { View } from "effect/ui";

export const pageHeading = Html.ref("Approval", "h1");

export const muted = "text-ink-muted";
export const row = "flex min-h-11 items-center gap-3";

export function approvalCard<M, R>(
  h: Html.H<M>,
  title: string,
  card: View.Children<M, R>,
  account: string | null,
  expiry: string | null,
  width: "narrow" | "wide" = "narrow",
) {
  return h.main
    .class("flex min-h-dvh flex-col items-center px-4 py-10")
    .children(
      h.div
        .class("w-full " + (width === "wide" ? "max-w-4xl" : "max-w-md"))
        .children(
          FrogMark(h, "mx-auto h-auto w-20"),
          h.h1
            .ref(pageHeading)
            .attr("tabindex", "-1")
            .class(
              "mt-4 text-center text-2xl font-semibold tracking-tight text-balance wrap-anywhere outline-none",
            )
            .children(title),
          h.div
            .class(
              "mt-6 flex flex-col gap-4 rounded-2xl border border-line bg-surface p-5 text-sm wrap-anywhere sm:p-6",
            )
            .children(card),
          account !== null &&
            h.p
              .class(`mt-4 text-center text-[0.8125rem] wrap-anywhere ${muted}`)
              .children(
                "Signed in as ",
                h.span.attr("data-personal", "").children(account),
                expiry !== null && h.span.class("block").children(`Request expires ${expiry}`),
              ),
        ),
    );
}

export const cardHeading = <M>(h: Html.H<M>, text: string) =>
  h.h2.class("text-base font-semibold text-balance").children(text);

export const trashLink = <M>(h: Html.H<M>) =>
  h.a.attr("href", AppRoute.Trash.href()).class(`shrink-0 ${linkClass}`).children("Open Trash");

export const statusId = "approval-status";

export function statusRow<M>(
  h: Html.H<M>,
  text: string,
  tone: string = muted,
  action: View.Children<M, never>[number] = null,
) {
  return h.div
    .class(text || action ? `-mb-2 ${row}` : "sr-only")
    .children(
      h.p.attrs({ role: "status", id: statusId }).class(`min-w-0 flex-1 ${tone}`).children(text),
      action,
    );
}
