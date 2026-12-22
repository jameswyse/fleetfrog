export const sidebarList = {
  toolbar: "flex items-center gap-1 p-2",
  scroller: "space-y-4 overflow-y-auto overscroll-contain px-2 pt-1 pb-6",
  group: "rounded-lg",
  heading:
    "flex min-h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-start text-[0.8125rem] font-semibold text-ink-muted hover:bg-ink/5 hover:text-ink",
  headingCount: "ms-auto text-xs font-normal tabular-nums",
  rows: "space-y-0.5",
  row: (current: boolean) =>
    "relative w-full rounded-lg px-2.5 text-start focus-visible:-outline-offset-2 " +
    (current
      ? "bg-accent/20 before:absolute before:inset-y-2 before:start-0 before:rounded-full before:border-s-4 before:border-accent"
      : "hover:bg-ink/5"),
};
