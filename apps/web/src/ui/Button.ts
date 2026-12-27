import { Button as KitButton } from "effect/ui/kit";

import type { Html } from "effect/ui/html";

const tones = {
  primary: "bg-accent text-accent-ink hover:bg-accent-hover",
  secondary: "border border-line bg-surface text-ink hover:bg-surface-raised",
  danger: "border border-danger/40 bg-danger-soft text-danger hover:border-danger",
  quietDanger: "text-danger hover:bg-danger-soft",
  quiet: "text-ink-muted hover:bg-surface-raised hover:text-ink",
} as const;

const sizes = {
  regular: "min-h-9 px-3 text-sm",
  compact: "min-h-8 px-2.5 text-[0.8125rem]",
} as const;

export function Button<M>(
  h: Html.H<M>,
  {
    tone = "secondary",
    size = "regular",
    className = "",
    type = "button",
    disabled = false,
    focusableWhenDisabled = false,
    onPress,
  }: {
    tone?: keyof typeof tones;
    size?: keyof typeof sizes;
    className?: string;
    type?: "button" | "submit" | "reset";
    disabled?: boolean;
    focusableWhenDisabled?: boolean;
    onPress?: M;
  } = {},
) {
  return KitButton(h, { props: { type, disabled, focusableWhenDisabled }, onPress }).class(
    `inline-flex items-center justify-center gap-2 rounded-md font-medium whitespace-nowrap max-xs:whitespace-normal transition-colors data-disabled:cursor-not-allowed data-disabled:opacity-60 ${sizes[size]} ${tones[tone]} ${className}`,
  );
}

export function Spinner<M>(h: Html.H<M>, className = "", size = "size-3") {
  return h.span
    .attr("aria-hidden", "true")
    .class(
      `inline-block ${size} shrink-0 rounded-full border-2 border-current border-e-transparent opacity-70 motion-safe:animate-spin ${className}`,
    );
}
