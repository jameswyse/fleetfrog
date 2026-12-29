import { Schema } from "effect";

import { Button } from "#/ui/Button.ts";

import { input } from "./directoryModel.ts";

import type { Renderer, View } from "effect/ui";
import type { Html } from "effect/ui/html";

export const SaveFailure = Schema.Literals(["Denied", "Changed", "LibraryItemGone", "Unavailable"]);
export type SaveFailure = typeof SaveFailure.Type;

export const refused = "Access denied. Check which account you're using.";

export function describeLoadFailure(
  failure: { readonly _tag: string } | null | undefined,
  what: string,
) {
  return failure === undefined
    ? null
    : failure?._tag === "Denied"
      ? refused
      : `Unable to load ${what}. FleetFrog will try again within a minute.`;
}

const saveFailures: Record<SaveFailure, string> = {
  Denied: refused,
  Changed: "This changed while you were saving. Try again.",
  LibraryItemGone: "That version is no longer in the Library. Choose another, then save.",
  Unavailable: "Couldn't save. Check your connection and try again.",
};

export function saveFailure({ _tag }: { readonly _tag: string }): SaveFailure {
  switch (_tag) {
    case "Denied":
      return "Denied";
    case "Conflict":
      return "Changed";
    case "LibraryVersionMissing":
      return "LibraryItemGone";
    default:
      return "Unavailable";
  }
}

const lineBreaks = /\s*[\r\n]+\s*/gu;

export const oneLine = (text: string) => text.replace(lineBreaks, " ");

export function textField<M>(
  h: Html.H<M>,
  options: {
    readonly name: string;
    readonly label: string;
    readonly placeholder?: string;
    readonly value: string;
    readonly limit: number;
    readonly showCount?: boolean;
    readonly autofocus: boolean;
    readonly saving: boolean;
    readonly error: string | null;
    readonly ref: Renderer.Ref<HTMLTextAreaElement>;
    readonly onInput: (value: string) => M;
    readonly submitted: M;
    readonly enterSubmits: boolean;
  },
) {
  const { name, error, submitted, enterSubmits } = options;
  const errorId = `record-${name}-error`;

  return h.div.key(name).children(
    h.label.class("block font-medium").children(
      options.showCount &&
        h.span
          .attr("aria-hidden", "true")
          .class("float-right font-normal text-ink-muted tabular-nums")
          .children(`${options.value.trim().length} / ${options.limit}`),
      options.label,
      h.textarea
        .ref(options.ref)
        .attrs({
          name,
          rows: "1",
          maxlength: options.showCount ? undefined : String(options.limit),
          placeholder: options.placeholder,
          autofocus: options.autofocus ? "" : undefined,
          autocomplete: "off",
          dir: "auto",
          readonly: options.saving ? "" : undefined,
          "aria-invalid": error === null ? undefined : "true",
          "aria-describedby": error === null ? undefined : errorId,
        })
        .value(options.value)
        .on("input", ({ value }) => options.onInput(value))
        .on(
          "keydown",
          ({ key, composing, ctrl, meta }) =>
            key === "Enter" && !composing && (enterSubmits || ctrl || meta) ? submitted : undefined,
          { preventDefault: true },
        )
        .class(
          input +
            " field-sizing-content max-h-60 resize-none py-1.5 font-normal placeholder:text-ink-muted aria-invalid:border-danger" +
            (enterSubmits ? " placeholder:truncate" : " min-h-20"),
        ),
    ),
    error !== null && h.p.attr("id", errorId).class("mt-1 text-danger").children(error),
  );
}

interface ChangedMeanwhile {
  readonly happened: string;
  readonly says: ReadonlyArray<string>;
  readonly saving: string;
}

function changedMeanwhile<M>(h: Html.H<M>, { happened, says, saving }: ChangedMeanwhile) {
  return h.div
    .key("changed")
    .class("space-y-2 rounded-md border border-line bg-canvas px-3 py-2.5")
    .children(
      h.p.class("font-medium").children(happened),
      says.length > 0 &&
        h.blockquote
          .class("max-h-40 space-y-1 overflow-y-auto border-s-2 border-line ps-3 wrap-anywhere")
          .children(
            says.map((text, index) =>
              h.p
                .key(String(index))
                .attr("dir", "auto")
                .class("whitespace-pre-line")
                .children(text),
            ),
          ),
      h.p.class("text-ink-muted").children(saving),
    );
}

export function formLayout<M, R>(
  h: Html.H<M>,
  options: {
    readonly saveLabel: string;
    readonly saving: boolean;
    readonly submitted: M;
    readonly cancelled: M;
    readonly fields: View.Children<M, R>;
    readonly changed: ChangedMeanwhile | null;
    readonly failure: SaveFailure | null;
  },
) {
  const { saving, submitted, changed, failure } = options;

  return h.form
    .attr("novalidate", "")
    .on("submit", submitted)
    .class("space-y-4 text-sm")
    .children(
      options.fields,
      h.div
        .key("notice")
        .attr("role", "status")
        .class("space-y-3 empty:sr-only")
        .children(
          changed && changedMeanwhile(h, changed),
          failure !== null &&
            (changed === null || failure !== "Changed") &&
            h.p.key("failure").class("text-danger").children(saveFailures[failure]),
        ),
      h.div
        .key("actions")
        .class("flex flex-wrap justify-end gap-2 max-md:[&_button]:min-h-11")
        .children(
          Button(h, { tone: "quiet", disabled: saving, onPress: options.cancelled }).children(
            "Cancel",
          ),
          Button(h, {
            tone: "primary",
            type: "submit",
            disabled: saving,
            focusableWhenDisabled: true,
          }).children(saving ? "Saving…" : options.saveLabel),
        ),
    );
}
