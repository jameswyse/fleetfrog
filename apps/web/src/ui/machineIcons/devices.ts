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

import type { DeviceName } from "@fleetfrog/protocol/domain/iconCatalogue";

const smallBox: IconNode = [
  ["rect", { width: 20, height: 8, x: 2, y: 8, rx: 2 }],
  ["path", { d: "M6 12h.01" }],
];

const largeBox: IconNode = [
  ["rect", { width: 18, height: 14, x: 3, y: 5, rx: 2 }],
  ["path", { d: "M7 15h.01M11 15h.01M15 15h.01" }],
];

export const deviceGlyphs: Partial<Record<DeviceName, IconNode>> = {
  macbook: Laptop,
  laptop: Laptop,
  "mac-mini": smallBox,
  "mac-studio": largeBox,
  "mac-pro": PcCase,
  imac: Monitor,
  desktop: PcCase,
  gaming: PcCase,
  "mini-pc": smallBox,
  sbc: CircuitBoard,
  "nas-2": HardDrive,
  "nas-4": HardDrive,
  server: Server,
  shelf: Server,
  cabinet: Server,
  gpu: Gpu,
  router: Router,
  switch: EthernetPort,
  vm: AppWindow,
  container: Container,
  cloud: Cloud,
  sandbox: Box,
  handheld: Gamepad2,
  "tv-box": smallBox,
  phone: Smartphone,
  tablet: Tablet,
  printer: Printer,
};
