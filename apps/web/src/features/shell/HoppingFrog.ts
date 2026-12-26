import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

import { hoppingFrog, hoppingFrogStyles } from "@fleetfrog/protocol/dashboard/waitingScreen";

import type { Html } from "effect/ui/html";

const drawFrog = Mount.make("DrawFrog", {}, (element: HTMLElement) =>
  Effect.sync(() => {
    const styles = new CSSStyleSheet();
    styles.replaceSync(hoppingFrogStyles);

    const drawing = element.attachShadow({ mode: "open" });
    drawing.adoptedStyleSheets = [styles];
    drawing.innerHTML = hoppingFrog;

    return Component.noop;
  }),
);

export const HoppingFrog = <M>(h: Html.H<M>) => h.div.onMount(drawFrog());
