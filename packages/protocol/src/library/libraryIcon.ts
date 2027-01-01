const picturePrefix = "image:";

export const pictureIcon = (sha256: string) => picturePrefix + sha256;

export const pictureInIcon = (icon: string) =>
  icon.startsWith(picturePrefix) ? icon.slice(picturePrefix.length) : null;
