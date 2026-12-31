import { createHash } from "node:crypto";

import { savedPagesPath } from "@fleetfrog/protocol/library/savedPage";
import { chatPath, chatViewerPath } from "@fleetfrog/protocol/library/shownItem";

import { frogArt } from "./frog.ts";

const styles = `
      .page { position: fixed; inset: 0; overflow: auto; background: light-dark(#f4f6f4, #111311); color: light-dark(#1b1c1b, #e5e9e5); font: 14px/1.43 ui-sans-serif, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
      .page > div { min-height: 100%; display: grid; }
      .page p, .page h1 { margin: 0; }
      .page .muted { color: light-dark(#5c605c, #9fa89f); }
      .page .loading { display: grid; place-content: center; justify-items: center; gap: 14px; padding-top: 44px; animation: appear 300ms ease-out 1s both, reveal 1ms linear 1s both; }
      .page .spinner, .page .frog { grid-area: 1 / 1; }
      .page .spinner { box-sizing: border-box; width: 64px; height: 64px; border: 3px solid light-dark(#1f68bc2e, #6ea0e12e); border-top-color: light-dark(#1f68bc, #6ea0e1); border-radius: 50%; }
      .page .frog { place-self: center; width: 34px; }
      .page .notice { box-sizing: border-box; display: grid; place-content: center; justify-items: center; gap: 12px; padding: 24px; text-align: center; }
      .page h1 { font-size: 16px; line-height: 1.5; font-weight: 600; }
      .page .notice p { max-width: 384px; overflow-wrap: anywhere; }
      .page button { min-width: 88px; min-height: 32px; padding: 0 10px; border: 1px solid light-dark(#dee3de, #2c312c); border-radius: 6px; background: light-dark(#ffffff, #181b18); color: inherit; font: 500 13px/1.5 ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
      .page button:focus-visible { outline: 2px solid light-dark(#1f68bc, #6ea0e1); outline-offset: 2px; }
      .page [hidden] { display: none; }
      @media (hover: hover) { .page button:hover { background: light-dark(#fafcfa, #1e221e); } }
      @media (prefers-reduced-motion: no-preference) { .page .spinner { animation: spin 1s linear infinite; } }
      @keyframes appear { from { opacity: 0; } }
      @keyframes reveal { from { visibility: hidden; } }
      @keyframes spin { to { rotate: 1turn; } }
    `;

const script = `
      const { viewer } = document.currentScript.dataset;
      const loading = document.querySelector(".loading");
      const notice = document.querySelector(".notice");
      const button = document.querySelector("button");
      const retryDelays = () => [1000, 3000, 10000];
      let attempts = 0;
      let state = "waiting";
      let delays = retryDelays();
      let retryTimer;
      let partialDownload = false;

      const stopRetries = () => {
        clearTimeout(retryTimer);
        delays = [];
      };

      const showNotice = () => {
        loading.hidden = true;
        notice.hidden = false;
        button.textContent = "Try again";
      };

      const open = async (manual = false) => {
        if (state !== "ready" && state !== "stalled") return;
        clearTimeout(retryTimer);
        state = "opening";
        attempts += 1;
        const attempt = attempts;
        const url = viewer + "?attempt=" + attempt;
        const feedback = manual ? new Promise((resolve) => setTimeout(resolve, 600)) : undefined;
        const timeout = setTimeout(() => {
          if (state === "opened") return;
          state = "stalled";
          showNotice();
        }, 8000);
        try {
          await import(url);
          state = "opened";
          stopRetries();
        } catch {
          await feedback;
          if (state === "opened" || attempt !== attempts) return;
          state = "ready";
          showNotice();
          const delay = delays.shift();
          if (delay === undefined) return;
          if (performance.getEntriesByName(url).some((entry) => entry.responseStatus >= 400)) return;
          retryTimer = setTimeout(openAgain, delay);
        } finally {
          clearTimeout(timeout);
        }
      };

      const openAgain = () => {
        if (document.visibilityState !== "visible") return;
        if (state === "opening" && delays.length === 0) delays = [0];
        open();
      };

      addEventListener("fleetfrog:viewer-download-failed", () => {
        partialDownload = true;
      });
      button.addEventListener("click", () => {
        stopRetries();
        button.textContent = "Trying…";
        if (partialDownload) location.reload();
        else open(true);
      });
      addEventListener("offline", stopRetries);
      addEventListener("online", () => {
        stopRetries();
        delays = retryDelays();
        openAgain();
      });
      document.addEventListener("visibilitychange", openAgain);
      addEventListener("load", () => {
        state = "ready";
        open();
      });
    `;

const scriptHash = `'sha256-${createHash("sha256").update(script).digest("base64")}'`;

export const itemPageHtml = (origin: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta
      http-equiv="Content-Security-Policy"
      content="script-src ${scriptHash} ${origin}${chatPath}/ ${origin}/assets/; frame-src ${origin}${savedPagesPath}/"
    />
    <title>FleetFrog</title>
    <style>${styles}</style>
  </head>
  <body>
    <main class="page">
      <div role="status">
        <p class="loading muted"><span class="spinner" aria-hidden="true"></span><svg class="frog" viewBox="0 3 158 119" aria-hidden="true">${frogArt}</svg>Loading…</p>
        <div class="notice" hidden>
          <svg class="muted" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M10.94 5.274A7 7 0 0 1 15.71 10h1.79a4.5 4.5 0 0 1 4.222 6.057" />
            <path d="M18.796 18.81A4.5 4.5 0 0 1 17.5 19H9A7 7 0 0 1 5.79 5.78" />
            <path d="m2 2 20 20" />
          </svg>
          <h1>This device can’t reach FleetFrog</h1>
          <p class="muted">The item opens from ${origin}. Check your connection or VPN, then try again.</p>
          <button type="button">Try again</button>
        </div>
      </div>
    </main>
    <script data-viewer="${origin}${chatViewerPath}">${script}</script>
  </body>
</html>
`;
