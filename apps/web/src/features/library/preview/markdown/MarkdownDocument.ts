import { Predicate, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { documentAnchor } from "../../../markdown/documentHeadings.ts";
import { drawMarkdown } from "../../../markdown/drawMarkdown.ts";
import { followBlocks } from "../../../markdown/followBlocks.ts";
import { followLinks } from "../../../markdown/followLinks.ts";
import { readMarkdown } from "../../../markdown/readMarkdown.ts";
import { tasksIn, tickOf, Tick } from "../../../markdown/tasks.ts";
import { withoutTicked, withTicks } from "../../../markdown/withTicks.ts";
import { countingHighlighter } from "../../../sessions/highlighted.ts";
import { holdPlace } from "../holdPlace.ts";
import { PreviewPlace } from "../previewPlace.ts";
import { documentViews } from "./documentViews.ts";
import { taskMatching } from "./frontMatter.ts";
import { SavedDocument } from "./prepareDocument.ts";

import type { FollowedDocument } from "../../../markdown/followBlocks.ts";

const Followed = Schema.declare(
  (value: unknown): value is FollowedDocument =>
    Predicate.hasProperty(value, "document") && Predicate.hasProperty(value, "revision"),
);

const Message = UiSchema.TaggedEnum({
  Followed: {},
  OpenedFile: { path: Schema.String },
  Ticked: { tick: Tick },
});
type Message = typeof Message.Type;

const Events = UiSchema.TaggedEnum({
  Changed: { marked: Schema.Boolean },
  Shown: { version: Schema.Int, freshly: Schema.Boolean },
  OpenedFile: { path: Schema.String },
  Ticked: { tick: Tick },
});

export const ShownTicks = Schema.Struct({
  waiting: Schema.Array(Tick),
  saved: Schema.Array(Schema.Struct({ tick: Tick, version: Schema.Int })),
});
type ShownTicks = typeof ShownTicks.Type;

const ticksAfter = (ticks: ShownTicks | null, version: number) =>
  ticks === null
    ? []
    : [
        ...ticks.saved.filter((saved) => saved.version > version).map(({ tick }) => tick),
        ...ticks.waiting,
      ];

const versionOf = ({ files }: SavedDocument, path: string) =>
  files.find((file) => file.path === path)?.version ?? 0;

const read = ({ text, properties, emoji }: SavedDocument) =>
  readMarkdown(text.slice(properties.length), emoji);

export const MarkdownDocument = Html.component({
  name: "MarkdownDocument",
  props: Schema.Struct({
    saved: SavedDocument,
    path: Schema.String,
    place: PreviewPlace,
    ticks: Schema.NullOr(ShownTicks),
    isDraft: Schema.Boolean,
  }),
  model: Schema.Struct({ followed: Followed, version: Schema.Int }),
  message: Message,
  events: Events,
}).make({
  init: ($) => {
    const { saved, path } = $.props;
    const version = versionOf(saved, path);

    return $.set({ followed: followBlocks(read(saved)), version }).emit(
      Events.Shown({ version, freshly: true }),
    );
  },
  onPropsChange: ({ saved }, previous) =>
    saved.text === previous.saved.text ? undefined : Message.Followed(),
  update: {
    Followed: ($) => {
      const { props, model } = $;
      const { saved, ticks } = props;
      const before = withTicks(model.followed, ticksAfter(ticks, model.version));
      const version = versionOf(saved, props.path);
      const after = followBlocks(read(saved), before);

      const followed = props.isDraft
        ? { ...after, changed: new Set<number>() }
        : withoutTicked(
            after,
            ticksAfter(ticks, version),
            taskMatching(saved.text, saved.properties.length),
          );

      return $.evolve({ followed, version })
        .emit(Events.Changed({ marked: followed.changed.size > 0 }))
        .emit(Events.Shown({ version, freshly: false }));
    },
    OpenedFile: ($, opened) => $.emit(opened),
    Ticked: ($, ticked) => $.emit(ticked),
  },
  view: (h, { followed, version }) => {
    const { saved, path, place, ticks, isDraft } = h.props;

    const shown = withTicks(
      followed,
      ticksAfter(ticks, version),
      taskMatching(saved.text, saved.properties.length),
    );

    const list = tasksIn(shown);
    const highlighter = countingHighlighter("");

    const views = documentViews<Message>(highlighter, saved, {
      path,
      linksHeadings: place === "dashboard",
      drawsDiagrams: place === "dashboard",
      openFile: isDraft ? null : (opened) => Message.OpenedFile({ path: opened }),
      tick:
        ticks === null
          ? null
          : (item, done) => {
              const tick = tickOf(list, item, done);

              return tick && Message.Ticked({ tick });
            },
    });

    return h.div.onMount(holdPlace()).children(
      saved.properties.rows.length > 0 &&
        h.table
          .key("properties")
          .attr("aria-label", "Document properties")
          .class("mb-5 w-full table-fixed text-start text-sm wrap-anywhere")
          .children(
            h.tbody
              .class("divide-y divide-line")
              .children(
                ...saved.properties.rows.map(({ name, value }) =>
                  h.tr
                    .key(name)
                    .children(
                      h.th
                        .attr("scope", "row")
                        .class("w-1/3 py-1.5 pe-4 text-start align-top font-medium text-ink-muted")
                        .children(name),
                      h.td.attr("dir", "auto").class("py-1.5 whitespace-pre-wrap").children(value),
                    ),
                ),
              ),
          ),
      drawMarkdown(h, shown, { highlighter, anchor: documentAnchor, views })
        .attr("dir", "auto")
        .class("space-y-3 wrap-break-word")
        .onMount(followLinks({ changesAddress: place === "dashboard" })),
    );
  },
});
