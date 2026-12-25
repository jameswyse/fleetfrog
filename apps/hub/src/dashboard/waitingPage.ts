const frog = `<g stroke="#073E30" stroke-width="8.5" stroke-linecap="round" stroke-linejoin="round" fill="none">
            <path d="M25 53C18 39 23 19 38 14C54 8 68 19 73 33C78 32 84 32 90 34C97 19 108 12 121 15C139 19 144 38 136 55C150 66 153 80 143 94C130 111 104 117 81 117C57 117 31 112 17 98C4 86 9 68 25 53Z" fill="#78DF3E" />
            <path d="M39 34L52 44L39 54" stroke-width="8" />
            <path d="M105 50H125" stroke-width="8" />
            <path d="M45 78C63 95 96 98 117 79" />
          </g>`;

const favicon = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -17 158 158">${frog}</svg>`,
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
          animation: hop 2.2s 2;
        }
        .ripple,
        .ripple:nth-child(n) {
          opacity: 0;
          animation: ripple 2.2s ease-out 2;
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

          for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
            meta.media = meta.dataset.scheme === colorScheme ? "all" : "not all";
          }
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
      <h1>${title}</h1>
      <p role="status">${status}</p>
    </main>
    <script>
      ${
        stillWaiting === undefined
          ? ""
          : `setTimeout(() => {
        document.querySelector("p").textContent = ${JSON.stringify(stillWaiting)};
      }, 600000);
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
