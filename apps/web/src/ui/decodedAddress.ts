export function decodedAddress(address: string) {
  try {
    return decodeURIComponent(address);
  } catch {
    return address;
  }
}
