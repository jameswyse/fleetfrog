export const shortestTextSearch = 3;

export const searchWords = (text: string): ReadonlyArray<string> => {
  const words = [...new Set(text.trim().split(/\s+/u))];
  const useful = words.filter((word) => word.length >= shortestTextSearch);

  return useful.length === 0 ? [text.trim()] : useful;
};
