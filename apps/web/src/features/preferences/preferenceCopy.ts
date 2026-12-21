import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

const colorSchemeKey = "fleetfrog.colorScheme";
const slowKey = "fleetfrog.slowProjectUpdates";
const blurPersonalKey = "fleetfrog.blurPersonal";

function readItem(key: string) {
  try {
    return localStorage.getItem(key);
    // oxlint-disable-next-line wyse/no-swallowed-errors -- Browsers that block site data throw on any use of storage.
  } catch {
    return null;
  }
}

function writeItem(key: string, value: string | null) {
  try {
    if (value === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, value);
    }
    // oxlint-disable-next-line eslint/no-empty -- The hub keeps the preferences, so the next page load applies them once it answers.
  } catch {}
}

export function loadCopy(): Preferences {
  const colorScheme = readItem(colorSchemeKey);

  return {
    colorScheme: colorScheme === "light" || colorScheme === "dark" ? colorScheme : "system",
    slowProjectUpdates: readItem(slowKey) === "on",
    blurPersonal: readItem(blurPersonalKey) === "on",
  } satisfies Preferences;
}

export function saveCopy({ colorScheme, blurPersonal, slowProjectUpdates }: Preferences) {
  writeItem(slowKey, slowProjectUpdates ? "on" : null);
  writeItem(colorSchemeKey, colorScheme === "system" ? null : colorScheme);
  writeItem(blurPersonalKey, blurPersonal ? "on" : null);
}

export function apply({ colorScheme, blurPersonal }: Preferences) {
  const root = document.documentElement;

  if (colorScheme === "system") {
    root.removeAttribute("data-color-scheme");
  } else {
    root.dataset.colorScheme = colorScheme;
  }

  root.toggleAttribute("data-blur-personal", blurPersonal);
}

export function preferenceKey(key: string | null) {
  return key === null || key === colorSchemeKey || key === blurPersonalKey || key === slowKey;
}
