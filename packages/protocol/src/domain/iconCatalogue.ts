export const devices = {
  macbook: "MacBook",
  laptop: "Laptop",
  "mac-mini": "Mac mini",
  "mac-studio": "Mac Studio",
  "mac-pro": "Mac Pro",
  imac: "iMac",
  desktop: "Desktop tower",
  gaming: "Gaming PC",
  "mini-pc": "Mini PC",
  sbc: "Raspberry Pi",
  "nas-2": "NAS, two bays",
  "nas-4": "NAS, four bays",
  server: "Server",
  shelf: "Rack server",
  cabinet: "Server rack",
  gpu: "Graphics card",
  router: "Router",
  switch: "Network switch",
  vm: "Virtual machine",
  container: "Container",
  cloud: "Cloud",
  sandbox: "Sandbox",
  handheld: "Handheld console",
  "tv-box": "TV box",
  phone: "Phone",
  tablet: "Tablet",
  printer: "3D printer",
} as const;
export type DeviceName = keyof typeof devices;

export function isDeviceName(name: string): name is DeviceName {
  return Object.hasOwn(devices, name);
}

export function lucideNames(names: readonly string[]) {
  return [
    ...names.map((name) =>
      name
        .replaceAll(/([A-Z]|(?<!x)\d+)/gu, "-$1")
        .slice(1)
        .toLowerCase(),
    ),
    "arrow-down-0-1",
    "arrow-down-1-0",
    "arrow-up-0-1",
    "arrow-up-1-0",
  ];
}
