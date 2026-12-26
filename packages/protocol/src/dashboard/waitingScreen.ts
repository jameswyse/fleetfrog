export const frogDrawing = `<g stroke="#073E30" stroke-width="8.5" stroke-linecap="round" stroke-linejoin="round" fill="none">
  <path d="M25 53C18 39 23 19 38 14C54 8 68 19 73 33C78 32 84 32 90 34C97 19 108 12 121 15C139 19 144 38 136 55C150 66 153 80 143 94C130 111 104 117 81 117C57 117 31 112 17 98C4 86 9 68 25 53Z" fill="#78DF3E" />
  <path d="M39 34L52 44L39 54" stroke-width="8" />
  <path d="M105 50H125" stroke-width="8" />
  <path d="M45 78C63 95 96 98 117 79" />
</g>`;

export const hoppingFrog = `<svg viewBox="0 3 158 119" aria-hidden="true">
  <g>
    <ellipse class="ripple" cx="79" cy="124" rx="76" ry="15" />
    <ellipse class="ripple" cx="79" cy="124" rx="76" ry="15" />
    <ellipse class="ripple" cx="79" cy="124" rx="76" ry="15" />
  </g>
  <path class="pad" d="M79 122L148.3 114.5A80 15 0 1 1 130.4 110.5Z" />
  <g class="frog">
    ${frogDrawing}
  </g>
</svg>`;

export const hoppingFrogStyles = `svg {
  display: block;
  width: min(clamp(11rem, 40vmin, 18rem), 40dvh);
  height: auto;
  margin: 0 auto;
  overflow: visible;
}
.ripple {
  fill: none;
  stroke: light-dark(#5aa7c9, #4f9cc4);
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
@media (prefers-reduced-motion: no-preference) {
  .frog {
    animation: hop 2.2s infinite;
  }
  .ripple,
  .ripple:nth-child(n) {
    opacity: 0;
    animation: ripple 2.2s ease-out infinite;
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
}`;

export const mayTakeMinutes = "After an update, this can take a few minutes.";
export const takingLong = "Still going. If it seems stuck, check the hub's log.";
export const longWaitMillis = 180_000;
