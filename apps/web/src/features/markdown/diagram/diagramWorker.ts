import { initialize, render } from "mermaid";

initialize({
  securityLevel: "strict",
  secure: ["theme", "themeVariables", "themeCSS", "darkMode", "fontFamily"],
  fontFamily: "ui-sans-serif, system-ui, sans-serif",
  output: { cssVariables: false },
  limits: { maxOutputLength: 1_000_000 },
});

const schemes = {
  light: { theme: "default", themeVariables: { background: "#ffffff" } },
  dark: { theme: "dark", themeVariables: { background: "#181b18" } },
} as const;

const pictureAddress = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;

async function draw(source: string) {
  const light = await render("diagram", source, { config: schemes.light });
  const dark = await render("diagram", source, { config: schemes.dark });

  return {
    light: pictureAddress(light.svg),
    dark: pictureAddress(dark.svg),
    width: light.width,
    height: light.height,
  };
}

addEventListener("message", ({ data }: MessageEvent<string>) => {
  void draw(data).then(
    (drawing) => postMessage(drawing),
    () => postMessage(null),
  );
});
