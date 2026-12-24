export function promptDuring<Prompt extends { readonly at: number | null }>(
  prompts: readonly Prompt[],
  time: number | null,
) {
  return time === null
    ? undefined
    : (prompts.findLast(({ at }) => at !== null && at <= time) ?? prompts[0]);
}
