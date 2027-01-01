import { devices, isDeviceName, type DeviceName } from "./iconCatalogue.ts";

const aliases = {
  macbook: "apple laptop notebook",
  laptop: "notebook",
  "mac-mini": "apple desktop",
  "mac-studio": "apple desktop",
  "mac-pro": "apple desktop tower",
  imac: "apple desktop all in one",
  desktop: "pc workstation",
  gaming: "desktop tower rgb",
  "mini-pc": "nuc desktop",
  sbc: "rpi single board computer",
  gpu: "video card",
  server: "homelab",
  shelf: "rackmount homelab",
  cabinet: "server cabinet homelab",
  "nas-2": "storage 2 bay network attached storage",
  "nas-4": "storage 4 bay network attached storage",
  "nas-8": "storage 8 bay network attached storage",
  "external-drive": "storage usb ssd hdd hard drive portable disk",
  vm: "guest hypervisor",
  container: "docker",
  cloud: "vps",
  sandbox: "virtual",
  router: "network wi-fi wifi gateway",
  modem: "network internet cable dsl ont",
  switch: "ethernet lan poe",
  "access-point": "network wi-fi wifi wireless ap wap",
  firewall: "network security gateway",
  ups: "power battery backup uninterruptible power supply",
  monitor: "screen display",
  tv: "television smart tv screen",
  "tv-box": "streaming media player set top box",
  "apple-tv": "tvos streaming media player",
  projector: "screen cinema",
  "games-console": "gaming game console xbox playstation ps5",
  handheld: "gaming steam deck switch",
  phone: "mobile smartphone iphone android",
  tablet: "ipad android",
  "e-reader": "ebook kindle kobo",
  smartwatch: "wearable apple watch",
  "vr-headset": "virtual reality goggles quest vision pro",
  "home-hub": "smart home automation zigbee matter",
  "smart-speaker": "smart home audio homepod echo alexa",
  "smart-display": "smart home screen nest hub",
  "smart-plug": "smart home socket outlet power",
  "smart-bulb": "smart home light lamp hue",
  camera: "smart home security ip camera cctv surveillance",
  doorbell: "smart home security camera ring",
  dock: "desk usb hub thunderbolt",
  kvm: "desk keyboard video mouse",
  keyboard: "desk typing",
  mouse: "desk pointer",
  webcam: "desk web camera video",
  microphone: "desk audio mic",
  headphones: "desk audio headset",
  printer: "3d printing filament fdm resin",
  "office-printer": "paper laser inkjet scanner",
} satisfies Record<DeviceName, string>;

const catalogue = Object.keys(devices)
  .filter(isDeviceName)
  .map((name) => ({
    name,
    label: devices[name],
    terms: [name, devices[name], aliases[name]].join(" ").toLowerCase().replaceAll("-", " "),
  }));

export function searchDevices(query: string) {
  const words = query
    .toLowerCase()
    .split(/[\s-]+/u)
    .filter(Boolean);

  return !words.length || (words.length === 1 && words[0] === "devices")
    ? catalogue
    : catalogue.filter(({ terms }) => words.every((word) => terms.includes(word)));
}
