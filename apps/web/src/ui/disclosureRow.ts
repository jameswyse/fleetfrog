import { ChevronRight } from "lucide";

import { Icon } from "./Icon.ts";

import type { Html } from "effect/ui/html";

export const disclosureRow =
  "flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-start text-sm max-xs:flex-wrap max-xs:gap-y-0 max-xs:py-1 hover:bg-surface-raised";

export function chevron<M>(h: Html.H<M>, { open }: { readonly open: boolean }) {
  return Icon(
    h,
    ChevronRight,
    "size-4 shrink-0 text-ink-muted " + (open ? "rotate-90" : "rtl:-scale-x-100"),
  );
}
