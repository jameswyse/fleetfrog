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
  gpu: "Graphics card",
  server: "Server",
  shelf: "Rack server",
  cabinet: "Server rack",
  "nas-2": "NAS, two bays",
  "nas-4": "NAS, four bays",
  "nas-8": "NAS, eight bays",
  "external-drive": "External drive",
  vm: "Virtual machine",
  container: "Container",
  cloud: "Cloud",
  sandbox: "Sandbox",
  router: "Router",
  modem: "Modem",
  switch: "Network switch",
  "access-point": "Access point",
  firewall: "Firewall",
  ups: "UPS",
  monitor: "Monitor",
  tv: "TV",
  "tv-box": "TV box",
  "apple-tv": "Apple TV",
  projector: "Projector",
  "games-console": "Games console",
  handheld: "Handheld console",
  phone: "Phone",
  tablet: "Tablet",
  "e-reader": "E-reader",
  smartwatch: "Smartwatch",
  "vr-headset": "VR headset",
  "home-hub": "Smart home hub",
  "smart-speaker": "Smart speaker",
  "smart-display": "Smart display",
  "smart-plug": "Smart plug",
  "smart-bulb": "Smart bulb",
  camera: "Camera",
  doorbell: "Video doorbell",
  dock: "Docking station",
  kvm: "KVM switch",
  keyboard: "Keyboard",
  mouse: "Mouse",
  webcam: "Webcam",
  microphone: "Microphone",
  headphones: "Headphones",
  printer: "3D printer",
  "office-printer": "Office printer",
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
