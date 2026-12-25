import { Predicate, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { documentAnchor } from "../../../markdown/documentHeadings.ts";
import { drawMarkdown } from "../../../markdown/drawMarkdown.ts";
import { followBlocks } from "../../../markdown/followBlocks.ts";
import { followLinks } from "../../../markdown/followLinks.ts";
import { readMarkdown } from "../../../markdown/readMarkdown.ts";
import { countingHighlighter } from "../../../sessions/highlighted.ts";
import { holdPlace } from "../holdPlace.ts";
import { PreviewPlace } from "../previewPlace.ts";
import { documentViews } from "./documentViews.ts";
import { SavedDocument } from "./ReadDocument.ts";

import type { FollowedDocument } from "../../../markdown/followBlocks.ts";

const Followed = Schema.declare(
  (value: unknown): value is FollowedDocument =>
    Predicate.hasProperty(value, "document") && Predicate.hasProperty(value, "revision"),
);

const Message = UiSchema.TaggedEnum({
  Followed: {},
  OpenedFile: { path: Schema.String },
});
type Message = typeof Message.Type;

const Events = UiSchema.TaggedEnum({
  Changed: { marked: Schema.Boolean },
  OpenedFile: { path: Schema.String },
});

const read = ({ text, emoji }: SavedDocument) => readMarkdown(text, emoji);

export const MarkdownDocument = Html.component({
  name: "MarkdownDocument",
  props: Schema.Struct({ saved: SavedDocument, path: Schema.String, place: PreviewPlace }),
  model: Schema.Struct({ followed: Followed }),
  message: Message,
  events: Events,
}).make({
  init: ($) => ({ followed: followBlocks(read($.props.saved)) }),
  onPropsChange: ({ saved }, previous) =>
    saved.text === previous.saved.text ? undefined : Message.Followed(),
  update: {
    Followed: ($) => {
      const followed = followBlocks(read($.props.saved), $.model.followed);

      return $.evolve({ followed }).emit(Events.Changed({ marked: followed.changed.size > 0 }));
    },
    OpenedFile: ($, opened) => $.emit(opened),
  },
  view: (h, { followed }) => {
    const { saved, path, place } = h.props;
    const highlighter = countingHighlighter("");

    const views = documentViews<Message>(highlighter, saved, {
      path,
      linksHeadings: place === "dashboard",
      drawsDiagrams: place === "dashboard",
      openFile: (opened) => Message.OpenedFile({ path: opened }),
    });

    return h.div.onMount(holdPlace()).children(
      drawMarkdown(h, followed, { highlighter, anchor: documentAnchor, views })
        .attr("dir", "auto")
        .class("space-y-3 wrap-break-word")
        .onMount(followLinks({ changesAddress: place === "dashboard" })),
    );
  },
});
