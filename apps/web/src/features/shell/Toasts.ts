import { CircleCheck, CircleSlash, RefreshCw, TriangleAlert, X } from "lucide";

import { AppRoute, titles } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { BatchId } from "@fleetfrog/protocol/domain/activity";

import { failedPage } from "./lateFailureToast.ts";

import type { Component } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { ToastItem, ToastProvider } from "effect/ui/kit";

function toastIcon<M>(h: Html.H<M>, type: string | undefined) {
  switch (type) {
    case "confirmed":
    case "done":
      return Icon(h, CircleCheck, "mt-0.5 text-clean");
    case "cancelled":
      return Icon(h, CircleSlash, "mt-0.5 text-ink-muted");
    case "reload":
      return Icon(h, RefreshCw, "mt-0.5 text-changes");
    case undefined:
    default:
      return Icon(h, TriangleAlert, "mt-0.5 text-danger");
  }
}

function toastAction<M>(h: Html.H<M>, { id, type }: ToastItem, route: AppRoute, onReload: M) {
  switch (type) {
    case "reload":
      return Button(h, { size: "compact", onPress: onReload }).children("Reload");
    case "cancelled":
    case "done":
    case "problem":
      return forwardLink(
        h,
        AppRoute.AuditLog.href({ search: { batch: BatchId.make(id) } }),
        "See details",
      );

    case "late": {
      const page = failedPage(id);

      return (
        page !== null &&
        AppRoute.print(page) !== AppRoute.print(route) &&
        forwardLink(h, AppRoute.print(page), `Open ${titles[page._tag]}`)
      );
    }

    case undefined:
    default:
      return false;
  }
}

export function Toasts<M>(
  h: Html.H<M>,
  toasts: Component.Headless.Parts<typeof ToastProvider>,
  { route, onReload }: { readonly route: AppRoute; readonly onReload: M },
) {
  const hidden = toasts.toasts.filter(({ limited }) => limited).length;

  return toasts.viewport(h.div.class("toasts")).children(
    toasts.toasts.map((toast) =>
      toasts
        .root({
          element: h.div.class(
            "toast flex items-start gap-3 rounded-xl border border-line bg-surface py-3 ps-4 pe-2 text-sm text-ink shadow-xl",
          ),
          toast,
        })
        .children(
          toastIcon(h, toast.type),
          h.div.class("flex min-w-0 flex-1 flex-col items-start gap-1.5").children(
            h.div.children(
              toasts
                .title({ element: h.p.class("font-medium wrap-anywhere"), toast })
                .children(toast.title),
              toast.description !== undefined &&
                toasts
                  .description({
                    element: h.p.class("line-clamp-4 text-ink-muted wrap-anywhere"),
                    toast,
                  })
                  .children(toast.description),
            ),
            h.div.class("empty:hidden").children(toastAction(h, toast, route, onReload)),
          ),
          toasts
            .close({
              element: h.button
                .attr("aria-label", "Dismiss")
                .class(
                  "-mt-1 grid size-8 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink pointer-coarse:size-11",
                ),
              toast,
            })
            .children(Icon(h, X)),
        ),
    ),
    hidden > 0 &&
      h.p
        .key("hidden")
        .class(
          "self-center rounded-md border border-line bg-surface px-3 py-1 text-xs font-medium text-ink-muted shadow-md",
        )
        .children(plural(hidden, "older notification")),
  );
}
