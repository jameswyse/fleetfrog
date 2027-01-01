import { fileColours } from "./codeTokens.ts";

addEventListener("message", ({ data }: MessageEvent<{ code: string; path: string }>) => {
  postMessage(fileColours(data.code, data.path));
});
