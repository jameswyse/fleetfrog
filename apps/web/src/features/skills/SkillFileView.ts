import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { File } from "lucide";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { SkillFile } from "@fleetfrog/protocol/skills/skillSet";

import { MarkdownDocument } from "../library/preview/markdown/MarkdownDocument.ts";
import { previewEmpty, previewFailure, previewNotice } from "../library/preview/previewNotice.ts";
import { ReadSkillFile, refreshSkillFiles } from "./readSkillFile.ts";
import { showInvisible } from "./showInvisible.ts";

const Message = UiSchema.TaggedEnum({ Retried: {} });

export const SkillFileView = Html.component({
  name: "SkillFileView",
  props: Schema.Struct({ owner: Schema.String, file: SkillFile }),
  model: Schema.Null,
  message: Message,
  queries: {
    contents: {
      query: ReadSkillFile,
      args: ({ props: { owner, file } }) => ({ owner, file }),
      dropPrevious: true,
    },
  },
})
  .make({
    init: () => null,
    update: { Retried: ($) => $.run(refreshSkillFiles.make({})) },
    view: (h) => {
      const { contents: read } = h.queries;
      const { file } = h.props;
      const contents = loadedValue(read);

      if (file.size === 0) {
        return h.div.class("min-h-40 grid").children(previewEmpty(h));
      }

      if (contents === null) {
        return AsyncResult.isFailure(read)
          ? h.div
              .class("min-h-60 grid")
              .children(previewFailure(h, { retrying: read.waiting, retry: Message.Retried() }))
          : paneLoadingMark(h, "Hub", "min-h-60");
      }

      switch (contents._tag) {
        case "Document":
          return h.div
            .class("mx-auto max-w-3xl px-5 py-6 text-[0.9375rem] leading-relaxed sm:px-8")
            .children(
              MarkdownDocument(h, {
                key: file.checksum,
                props: {
                  saved: contents.document,
                  path: file.path,
                  place: "dashboard",
                  ticks: null,
                  isDraft: true,
                },
              }),
            );
        case "Text":
          return h.pre
            .attrs({ dir: "auto", tabindex: "0", "aria-label": file.path })
            .class(
              "p-4 font-mono text-[0.8125rem] leading-relaxed wrap-anywhere whitespace-pre-wrap focus-visible:-outline-offset-2 sm:p-5",
            )
            .children(showInvisible(contents.text));
        case "Picture":
          return h.div
            .class("grid place-items-center p-5")
            .children(
              h.img
                .attrs({ src: contents.address, alt: file.path })
                .class("max-h-[70dvh] max-w-full"),
            );
        case "NotText":
        case "TooLarge":
          return h.div
            .class("min-h-60 grid")
            .children(
              previewNotice(
                h,
                File,
                "No preview",
                contents._tag === "TooLarge"
                  ? "This file is too large to show here. Machines install it as it is."
                  : "This file isn’t text or a picture. Machines install it as it is.",
              ),
            );

        default: {
          const _exhaustive: never = contents;

          return _exhaustive;
        }
      }
    },
  })
  .pipe(Component.provide(ReadSkillFile.layer));
