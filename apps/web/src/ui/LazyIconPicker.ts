import { Effect } from "effect";
import { Component, Mount } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ArrowLeft } from "lucide";

import { Button } from "./Button.ts";
import { Icon } from "./Icon.ts";
import { PanelLoading } from "./Loading.ts";

export const iconTrigger = Html.ref("Choose icon", "button");
const backButton = Html.ref("Back from icons", "button");

export const focusBack = HtmlCommand.focus(backButton, () => Component.noop);
export const focusTrigger = HtmlCommand.focus(iconTrigger, () => Component.noop);

const backOnEscape = Mount.make("BackFromIcons", {}, (button: HTMLButtonElement) => {
  const dialog = button.closest('[role="dialog"]');

  const back = (event: Event) => {
    if (
      event instanceof KeyboardEvent &&
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !event.isComposing
    ) {
      event.preventDefault();
      button.click();
    }
  };

  return Effect.acquireRelease(
    Effect.sync(() => dialog?.addEventListener("keydown", back)),
    () => Effect.sync(() => dialog?.removeEventListener("keydown", back)),
  ).pipe(Effect.as(Component.noop));
});

export function iconPickerBack<M>(
  h: Html.H<M>,
  { label, onPress, disabled }: { label: string; onPress: M; disabled: boolean },
) {
  return Button(h, {
    tone: "quiet",
    className: "-ms-3 self-start max-md:min-h-11",
    onPress,
    disabled,
  })
    .ref(backButton)
    .onMount(backOnEscape())
    .children(Icon(h, ArrowLeft), label);
}

export const LazyIconPicker = Component.lazy("IconPicker", () =>
  import("./IconPicker.ts").then((module) => module.IconPicker),
);

export function openingIconPicker<M>(h: Html.H<M>, { _tag }: Component.Lazy.Result) {
  return _tag === "Failure"
    ? h.p
        .attr("role", "alert")
        .class("py-6 text-center text-ink-muted")
        .children("Unable to load the icons. Close this and try again.")
    : PanelLoading(h, "Loading icons…", "py-6");
}
