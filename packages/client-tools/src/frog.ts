export const frogArt = `<g stroke="#073E30" stroke-width="8.5" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M25 53C18 39 23 19 38 14C54 8 68 19 73 33C78 32 84 32 90 34C97 19 108 12 121 15C139 19 144 38 136 55C150 66 153 80 143 94C130 111 104 117 81 117C57 117 31 112 17 98C4 86 9 68 25 53Z" fill="#78DF3E"/><path d="M39 34L52 44L39 54M105 50H125" stroke-width="8"/><path d="M45 78C63 95 96 98 117 79"/></g>`;

const squareFrog = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -12 160 160">${frogArt}</svg>`;

export const frogIcon = {
  src: `data:image/svg+xml;base64,${Buffer.from(squareFrog).toString("base64")}`,
  mimeType: "image/svg+xml",
  sizes: ["any"],
};
