import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { BrowserHost } from "effect/ui/html";

import { ChatViewer } from "./ChatViewer.ts";
import { mcpAppHost } from "./mcpAppHost.ts";

import "../../styles.css";

const root = document.createElement("div");
root.className = "h-full";
document.documentElement.classList.add("overflow-hidden");
document.body.className = "h-dvh";
document.body.replaceChildren(root);

BrowserHost.mount(ChatViewer, {}, root).pipe(
  Layer.provide([FetchHttpClient.layer, mcpAppHost]),
  Layer.launch,
  Effect.withTracerEnabled(false),
  Effect.runFork,
);
