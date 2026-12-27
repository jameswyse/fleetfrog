import { Schema } from "effect";
import { Router } from "effect/ui";
import { Html } from "effect/ui/html";

import { LoadingReason, pageLoadingMark } from "#/ui/Loading.ts";
import { sectionBody, titleHeading } from "#/ui/sectionBand.ts";

import type { Renderer, View } from "effect/ui";

export const LoadingTrash = Html.component({
  name: "LoadingTrash",
  props: Schema.Struct({ reason: LoadingReason }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  subscriptions: () => [Router.unsettled],
  view: (h) => pageLoadingMark(h, h.props.reason),
});

export const trashList = `divide-y divide-line text-sm ${sectionBody}`;

export function trashSection<M, R>(
  h: Html.H<M>,
  options: {
    readonly id: string;
    readonly title: string;
    readonly heading?: Renderer.Ref<HTMLHeadingElement>;
    readonly action?: View.Children<M, R>[number];
    readonly content: View.Children<M, R>;
  },
) {
  const { id, title, heading, action, content } = options;

  const name = h.h2.attrs({ id, tabindex: "-1" }).class("scroll-mt-20 text-base font-semibold");

  return h.section
    .attr("aria-labelledby", id)
    .children(
      h.div
        .class(`${titleHeading} justify-between pe-1.5`)
        .children((heading ? name.ref(heading) : name).children(title), action),
      ...content,
    );
}

export function emptyTrash<M>(h: Html.H<M>, text: string) {
  return h.p.key("empty").class(`px-4 py-3.5 text-sm text-ink-muted ${sectionBody}`).children(text);
}
