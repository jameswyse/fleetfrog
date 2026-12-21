import { LogIn } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import type { Html } from "effect/ui/html";

export const providerClass =
  "inline-flex min-h-11 w-full items-center justify-center gap-2.5 rounded-lg border border-line bg-surface px-3 text-sm font-medium text-ink shadow-[0_1px_2px_oklch(0_0_0/0.05)] hover:bg-surface-raised";

export function ProviderButtonContent<M>(
  h: Html.H<M>,
  { icon, name }: { icon: string | null; name: string },
) {
  return [
    icon === null
      ? Icon(h, LogIn, "text-ink-muted")
      : h.img.attrs({ src: "/auth/provider-icon/" + icon, alt: "" }).class("size-5 object-contain"),
    "Sign in with " + name,
  ];
}
