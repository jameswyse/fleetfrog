import { Field, Input, Switch as KitSwitch } from "effect/ui/kit";

import type { Html } from "effect/ui/html";

export function TextField<M>(
  h: Html.H<M>,
  options: {
    label: string;
    name: string;
    error?: string | undefined;
    hint?: string | undefined;
    element?: Html.H<M>["input"];
  } & (
    | { value: string; disabled?: boolean; onUpdate: (value: string) => M }
    | { value?: never; onUpdate?: never }
  ),
) {
  const described = options.error === undefined && options.hint !== undefined;

  const input = (options.element ?? h.input)
    .attr("name", options.name)
    .class(
      "min-h-9 w-full rounded-md border border-line bg-canvas px-2.5 text-sm aria-invalid:border-danger",
    );

  return Field(h, {
    key: options.name,
    props: { invalid: options.error !== undefined, described },
    view: (p) =>
      p.root(h.div.class("space-y-1.5")).children(
        p.label(h.label.class("block text-sm font-medium")).children(options.label),
        options.value === undefined
          ? p.control(input)
          : Input(h, {
              element: p.control(input),
              props: { value: options.value, disabled: options.disabled },
              onUpdate: ({ value }) => options.onUpdate(value),
            }),
        described && p.description(h.p.class("text-sm text-ink-muted")).children(options.hint),
        p.error(h.p.class("text-sm text-danger"))?.children(options.error),
      ),
  });
}

export function Switch<M>(
  h: Html.H<M>,
  options: {
    id?: string;
    checked: boolean;
    disabled?: boolean;
    readOnly?: boolean;
    label: string;
    descriptionId?: string;
    onToggle: (checked: boolean) => M;
  },
) {
  return KitSwitch(h, {
    props: {
      checked: options.checked,
      disabled: options.disabled ?? false,
      readOnly: options.readOnly ?? false,
    },
    onToggle: ({ checked }) => options.onToggle(checked),
    view: (p) =>
      p
        .root(
          h.button
            .attrs({
              id: options.id,
              "aria-label": options.label,
              "aria-describedby": options.descriptionId,
            })
            .class(
              "group relative inline-flex h-6 w-10 shrink-0 items-center rounded-full bg-ink-muted transition-colors after:absolute after:-inset-x-1 after:-inset-y-2 max-md:after:-inset-y-2.5 hover:bg-ink disabled:cursor-not-allowed disabled:opacity-60 aria-checked:bg-accent aria-checked:hover:bg-accent-hover forced-colors:border",
            ),
        )
        .children(
          p.thumb(
            h.span.class(
              "ms-1 size-4 rounded-full bg-surface transition-transform group-aria-checked:translate-x-4 group-aria-checked:bg-accent-ink motion-reduce:transition-none rtl:group-aria-checked:-translate-x-4 forced-colors:bg-[ButtonText]!",
            ),
          ),
        ),
  });
}
