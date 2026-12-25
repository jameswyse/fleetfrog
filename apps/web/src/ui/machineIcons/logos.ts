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
