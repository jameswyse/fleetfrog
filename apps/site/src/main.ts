import { startPond } from "./pond.ts";

function find<T extends Element>(selector: string, kind: abstract new () => T) {
  const found = document.querySelector(selector);

  if (!(found instanceof kind)) {
    throw new Error(`The page has no ${kind.name} matching ${selector}.`);
  }

  return found;
}

if (location.hostname === "fleetfrog.dev") {
  find("[data-mac-download]", HTMLAnchorElement).href += "/download/FleetFrog.dmg";
  find("[data-mac-label]", HTMLSpanElement).textContent = "Download for macOS";
}

const pond = find("[data-pond]", HTMLCanvasElement).getContext("2d");

if (pond !== null) {
  startPond(find("[data-hero]", HTMLElement), pond, find("[data-frog]", SVGSVGElement), [
    ...document.querySelectorAll("[data-pond-text]"),
  ]);
}
