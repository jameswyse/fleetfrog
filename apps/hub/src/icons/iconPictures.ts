import pictures from "./pictures.json" with { type: "json" };

const urls = new Map(
  Object.entries(pictures).map(([key, { png }]) => [key, "data:image/png;base64," + png]),
);

const names = new Map([...urls].map(([key, url]) => [url, key]));

export function pictureIcon(icon: string | null) {
  return icon === null ? null : (urls.get(icon) ?? icon);
}

export function withPicture<T extends { readonly icon: string | null }>(row: T) {
  return { ...row, icon: pictureIcon(row.icon) };
}

export function fromEarlierDashboard<T extends { readonly icon: string | null }>(row: T) {
  const name = row.icon && names.get(row.icon);

  return name ? { ...row, icon: name } : row;
}
