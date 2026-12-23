import {
  AppWindow,
  Box,
  CircuitBoard,
  Cloud,
  Container,
  EthernetPort,
  Gamepad2,
  Gpu,
  HardDrive,
  Laptop,
  Monitor,
  PcCase,
  Printer,
  Router,
  Server,
  Smartphone,
  Tablet,
  type IconNode,
} from "lucide";

const smallBox: IconNode = [
  ["rect", { width: 20, height: 8, x: 2, y: 8, rx: 2 }],
  ["path", { d: "M6 12h.01" }],
];

const largeBox: IconNode = [
  ["rect", { width: 18, height: 14, x: 3, y: 5, rx: 2 }],
  ["path", { d: "M7 15h.01M11 15h.01M15 15h.01" }],
];

export const devices = {
  macbook: { label: "MacBook", glyph: Laptop },
  laptop: { label: "Laptop", glyph: Laptop },
  "mac-mini": { label: "Mac mini", glyph: smallBox },
  "mac-studio": { label: "Mac Studio", glyph: largeBox },
  "mac-pro": { label: "Mac Pro", glyph: PcCase },
  imac: { label: "iMac", glyph: Monitor },
  desktop: { label: "Desktop tower", glyph: PcCase },
  gaming: { label: "Gaming PC", glyph: PcCase },
  "mini-pc": { label: "Mini PC", glyph: smallBox },
  sbc: { label: "Raspberry Pi", glyph: CircuitBoard },
  "nas-2": { label: "NAS, two bays", glyph: HardDrive },
  "nas-4": { label: "NAS, four bays", glyph: HardDrive },
  server: { label: "Server", glyph: Server },
  shelf: { label: "Rack server", glyph: Server },
  cabinet: { label: "Server rack", glyph: Server },
  gpu: { label: "Graphics card", glyph: Gpu },
  router: { label: "Router", glyph: Router },
  switch: { label: "Network switch", glyph: EthernetPort },
  vm: { label: "Virtual machine", glyph: AppWindow },
  container: { label: "Container", glyph: Container },
  cloud: { label: "Cloud", glyph: Cloud },
  sandbox: { label: "Sandbox", glyph: Box },
  handheld: { label: "Handheld console", glyph: Gamepad2 },
  "tv-box": { label: "TV box", glyph: smallBox },
  phone: { label: "Phone", glyph: Smartphone },
  tablet: { label: "Tablet", glyph: Tablet },
  printer: { label: "3D printer", glyph: Printer },
} satisfies Record<string, { readonly label: string; readonly glyph: IconNode }>;

export type DeviceName = keyof typeof devices;

export function isDeviceName(name: string): name is DeviceName {
  return Object.hasOwn(devices, name);
}
