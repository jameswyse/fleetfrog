import { createServer } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { Duration, Effect, Layer } from "effect";
import { HttpServer, HttpServerResponse } from "effect/http";

import { nodeServer } from "../http/nodeServer.ts";
import { listenOnServeSocket } from "../http/serveSocket.ts";
import { HubConfig } from "../hubConfig.ts";

const frog = `<g stroke="#073E30" stroke-width="8.5" stroke-linecap="round" stroke-linejoin="round" fill="none">
            <path d="M25 53C18 39 23 19 38 14C54 8 68 19 73 33C78 32 84 32 90 34C97 19 108 12 121 15C139 19 144 38 136 55C150 66 153 80 143 94C130 111 104 117 81 117C57 117 31 112 17 98C4 86 9 68 25 53Z" fill="#78DF3E" />
            <path d="M39 34L52 44L39 54" stroke-width="8" />
            <path d="M105 50H125" stroke-width="8" />
            <path d="M45 78C63 95 96 98 117 79" />
          </g>`;

const favicon = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -17 158 158">${frog}</svg>`,
);

const page = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <link rel="icon" href="data:image/svg+xml,${favicon}" />
    <title>FleetFrog is starting</title>
    <style>
      :root {
        color-scheme: light dark;
        --canvas: light-dark(#f4f7f3, #131714);
        --ink: light-dark(#1c211d, #e8ece8);
        --muted: light-dark(#5b645c, #a4ada5);
        --water: light-dark(#5aa7c9, #4f9cc4);
      }
      body {
        display: grid;
        place-items: center;
        min-height: 100dvh;
        margin: 0;
        padding: 1.5rem;
        box-sizing: border-box;
        overflow-x: hidden;
        background: var(--canvas);
        color: var(--ink);
        font: 1rem/1.5 system-ui, sans-serif;
        text-align: center;
      }
      main {
        position: relative;
      }
      svg {
        display: block;
        width: clamp(11rem, 40vmin, 18rem);
        height: auto;
        margin: 0 auto;
        overflow: visible;
      }
      .ripple {
        fill: none;
        stroke: var(--water);
        stroke-width: 2.5;
        opacity: 0.3;
        transform-origin: 79px 124px;
      }
      .ripple:nth-child(2) {
        transform: scale(1.5);
        opacity: 0.18;
      }
      .ripple:nth-child(3) {
        transform: scale(2);
        opacity: 0.09;
      }
      .pad {
        fill: light-dark(#8fce9a, #23562e);
      }
      .frog {
        transform-origin: 79px 117px;
      }
      h1 {
        margin: 3.5rem 0 0;
        font-size: 1.5rem;
        font-weight: 650;
        letter-spacing: -0.01em;
      }
      p {
        margin: 0.375rem 0 0;
        color: var(--muted);
        text-wrap: balance;
      }
      @media (prefers-reduced-motion: no-preference) {
        .frog {
          animation: hop 2.4s infinite;
        }
        .ripple,
        .ripple:nth-child(n) {
          opacity: 0;
          animation: ripple 2.4s ease-out infinite;
        }
        .ripple:nth-child(2) {
          animation-delay: 0.18s;
        }
        .ripple:nth-child(3) {
          animation-delay: 0.36s;
        }
      }
      @keyframes hop {
        0%,
        50%,
        100% {
          transform: none;
          animation-timing-function: ease-in-out;
        }
        58% {
          transform: scale(1.06, 0.9);
          animation-timing-function: cubic-bezier(0.2, 0.6, 0.4, 1);
        }
        74% {
          transform: translateY(-44px) scale(0.97, 1.04);
          animation-timing-function: cubic-bezier(0.6, 0, 0.8, 0.4);
        }
        88% {
          transform: scale(1.08, 0.88);
          animation-timing-function: ease-out;
        }
        95% {
          transform: scale(0.99, 1.02);
        }
      }
      @keyframes ripple {
        0%,
        86% {
          transform: scale(0.6);
          opacity: 0;
        }
        88% {
          transform: scale(0.8);
          opacity: 0.8;
        }
        100% {
          transform: scale(2.1);
          opacity: 0;
        }
      }
    </style>
    <script>
      try {
        const colorScheme = localStorage.getItem("fleetfrog.colorScheme");

        if (colorScheme === "light" || colorScheme === "dark") {
          document.documentElement.style.colorScheme = colorScheme;
        }
      } catch {}
    </script>
  </head>
  <body>
    <main>
      <svg viewBox="0 3 158 119" aria-hidden="true">
        <g>
          <ellipse class="ripple" cx="79" cy="124" rx="76" ry="15" />
          <ellipse class="ripple" cx="79" cy="124" rx="76" ry="15" />
          <ellipse class="ripple" cx="79" cy="124" rx="76" ry="15" />
        </g>
        <path class="pad" d="M79 122L148.3 114.5A80 15 0 1 1 130.4 110.5Z" />
        <g class="frog">
          ${frog}
        </g>
      </svg>
      <h1>FleetFrog is starting</h1>
      <p role="status">After an upgrade, this can take a few minutes.</p>
    </main>
    <script>
      setTimeout(() => {
        document.querySelector("p").textContent =
          "Still going. If it seems stuck, check the hub's log.";
      }, 600000);

      setInterval(async () => {
        try {
          const { status } = await fetch("/", { cache: "no-store" });

          if (status < 500) {
            location.reload();
          }
        } catch {}
      }, 2000);
    </script>
  </body>
</html>
`;

const starting = HttpServerResponse.text(page, {
  status: 503,
  contentType: "text/html; charset=utf-8",
  headers: { "cache-control": "no-store", connection: "close", "retry-after": "5" },
});

export const StartingPage = Layer.unwrap(
  HubConfig.useSync(({ dashboardPort, dashboardSocket, host }) => {
    const server = createServer();

    const served = HttpServer.serve(Effect.succeed(starting)).pipe(
      Layer.provideMerge(
        nodeServer(server, {
          port: dashboardPort,
          host: host ?? undefined,
          shutdownGrace: Duration.millis(100),
          websocket: { maxPayload: 1024 },
        }),
      ),
    );

    return dashboardSocket === null
      ? served
      : Layer.effectDiscard(listenOnServeSocket(server, dashboardSocket)).pipe(
          Layer.provideMerge(served),
        );
  }),
).pipe(Layer.provide(NodeFileSystem.layer));
