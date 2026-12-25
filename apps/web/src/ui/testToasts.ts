import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { HtmlPlay } from "effect/ui/html/testing";
import { ToastProvider } from "effect/ui/kit";

import type { View } from "effect/ui";

export const besideToasts = <M, R>(h: Html.H<M>, content: View.Content<M, R>) =>
  ToastProvider(h, {
    view: ({ viewport, toasts, title }) =>
      h.div.children(
        content,
        viewport(h.div).children(
          toasts
            .filter(({ transitionStatus }) => transitionStatus !== "ending")
            .map((toast) => title({ element: h.p.key(toast.id), toast }).children(toast.title)),
        ),
      ),
  });

export const playWithToasts = <R>(view: (h: Html.H<never>) => View.Content<never, R>) =>
  HtmlPlay.make(
    Html.component({ name: "WithToasts", model: Schema.Null, message: Schema.Never }).make({
      init: () => null,
      update: () => null,
      view: (h) => besideToasts(h, view(h)),
    }),
    {},
  );
