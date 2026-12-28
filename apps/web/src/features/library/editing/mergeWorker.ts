import { mergeText, type MergeInput } from "./mergeText.ts";

addEventListener("message", ({ data }: MessageEvent<MergeInput>) => {
  postMessage(mergeText(data));
});
