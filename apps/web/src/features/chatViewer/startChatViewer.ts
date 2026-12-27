import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { BrowserHost } from "effect/ui/html";

import { ChatViewer } from "./ChatViewer.ts";
import { mcpAppHost } from "./mcpAppHost.ts";

import "../../styles.css";

const loadingTime = Math.max(
  0,
  ...document.getAnimations().map(({ currentTime }) => Number(currentTime)),
);

const root = document.createElement("div");
root.id = "root";
root.className = "h-full";
document.documentElement.classList.add("overflow-hidden");
document.body.className = "h-dvh";
document.body.replaceChildren(root);
document.body.insertAdjacentHTML(
  "beforeend",
  '<div class="page-loader" role="status"><p><span>Loading…</span></p><p class="anchored-loader"><span>Loading…</span></p></div>',
);

for (const animation of document.getAnimations()) {
  animation.currentTime = loadingTime;
}

BrowserHost.mount(ChatViewer, {}, root).pipe(
  Layer.provide([FetchHttpClient.layer, mcpAppHost]),
  Layer.launch,
  Effect.withTracerEnabled(false),
  Effect.runFork,
);
