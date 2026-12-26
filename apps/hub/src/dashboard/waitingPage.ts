import {
  frogDrawing,
  hoppingFrog,
  hoppingFrogStyles,
  longWaitMillis,
} from "@fleetfrog/protocol/dashboard/waitingScreen";

const favicon = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -17 158 158">${frogDrawing}</svg>`,
);

export function waitingPage({
  title,
  status,
  stillWaiting,
}: {
  readonly title: string;
  readonly status: string;
  readonly stillWaiting?: string;
}) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta
      name="theme-color"
      media="(prefers-color-scheme: light)"
      content="#f4f7f3"
      data-scheme="light"
    />
    <meta
      name="theme-color"
      media="(prefers-color-scheme: dark)"
      content="#131714"
      data-scheme="dark"
    />
    <link rel="icon" href="data:image/svg+xml,${favicon}" />
    <title>${title}</title>
    <style>
      :root {
        color-scheme: light dark;
        --canvas: light-dark(#f4f7f3, #131714);
        --ink: light-dark(#1c211d, #e8ece8);
        --muted: light-dark(#5b645c, #a4ada5);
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
      ${hoppingFrogStyles}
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
      button {
        min-height: 2.75rem;
        margin-top: 1.25rem;
        padding: 0 0.75rem;
        border: 0;
        border-radius: 0.375rem;
        background: none;
        color: var(--muted);
        font: inherit;
        font-size: 0.875rem;
        cursor: pointer;
      }
      button:hover {
        color: var(--ink);
      }
      main[data-paused] :is(.frog, .ripple) {
        animation-play-state: paused;
      }
      @media (prefers-reduced-motion: reduce) {
        button {
          display: none;
        }
      }
    </style>
    <script>
      try {
        const colorScheme = localStorage.getItem("fleetfrog.colorScheme");

        if (colorScheme === "light" || colorScheme === "dark") {
          document.documentElement.style.colorScheme = colorScheme;

          for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
            meta.media = meta.dataset.scheme === colorScheme ? "all" : "not all";
          }
        }
      } catch {}
    </script>
  </head>
  <body>
    <main>
      ${hoppingFrog}
      <h1>${title}</h1>
      <p role="status">${status}</p>
      <button type="button">Pause animation</button>
    </main>
    <script>
      document.querySelector("button").addEventListener("click", ({ currentTarget }) => {
        const paused = document.querySelector("main").toggleAttribute("data-paused");

        currentTarget.textContent = paused ? "Play animation" : "Pause animation";
      });
      ${
        stillWaiting === undefined
          ? ""
          : `setTimeout(() => {
        document.querySelector("p").textContent = ${JSON.stringify(stillWaiting)};
      }, ${longWaitMillis});
`
      }
      async function openWhenAnswered() {
        try {
          const { status } = await fetch("/", {
            cache: "no-store",
            redirect: "manual",
            signal: AbortSignal.timeout(10000),
          });

          if (status < 500) {
            return location.reload();
          }
        } catch {}

        setTimeout(openWhenAnswered, 2000);
      }

      setTimeout(openWhenAnswered, 2000);
    </script>
  </body>
</html>
`;
}
