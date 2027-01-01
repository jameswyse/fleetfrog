export const logos = {
  "arch-linux": "Arch Linux",
  boat: "Boat",
  "debian-linux": "Debian",
  docker: "Docker",
  fedora: "Fedora",
  git: "Git",
  grafana: "Grafana",
  hetzner: "Hetzner",
  "home-assistant": "Home Assistant",
  immich: "Immich",
  jellyfin: "Jellyfin",
  kubernetes: "Kubernetes",
  linux: "Linux",
  "microsoft-windows": "Windows",
  nixos: "NixOS",
  nvidia: "NVIDIA",
  opnsense: "OPNsense",
  "pi-hole": "Pi-hole",
  plex: "Plex",
  postgresql: "PostgreSQL",
  proxmox: "Proxmox",
  qnap: "QNAP",
  "raspberry-pi": "Raspberry Pi",
  synology: "Synology",
  tailscale: "Tailscale",
  truenas: "TrueNAS",
  "ubiquiti-unifi": "UniFi",
  "ubuntu-linux": "Ubuntu",
  unraid: "Unraid",
} as const;

export type LogoName = keyof typeof logos;

export function isLogoName(name: string): name is LogoName {
  return Object.hasOwn(logos, name);
}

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
