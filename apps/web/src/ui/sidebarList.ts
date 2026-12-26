const section = "px-2 py-1";

export const sidebarList = {
  toolbar: "flex items-center gap-1 p-2 max-xs:gap-0",
  scroller: "space-y-2 overflow-y-auto overscroll-contain pt-1 pb-6",
  sections: "space-y-2 overflow-y-clip",
  group: section + " group-band",
  ungrouped: section,
  heading:
    "mb-0.5 flex min-h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-start text-[0.8125rem] font-semibold text-ink-muted hover:bg-ink/5 hover:text-ink",
  headingCount: "ms-auto text-xs font-normal tabular-nums",
  rows: "space-y-0.5",
  row: (current: boolean) =>
    "relative w-full rounded-md px-2.5 text-start focus-visible:outline-ink focus-visible:outline-dashed " +
    (current
      ? "bg-[color-mix(in_srgb,var(--accent)_20%,var(--surface))] before:pointer-events-none before:absolute before:inset-0 before:rounded-md before:border-2 before:border-accent focus-visible:-outline-offset-5"
      : "hover:bg-ink/5 focus-visible:-outline-offset-2"),
};
