export function holdPageStill() {
  const page = document.documentElement;
  const stayStill = () => undefined;

  Object.defineProperty(page, "scrollBy", { configurable: true, value: stayStill });

  return () => {
    if (page.scrollBy === stayStill) {
      Reflect.deleteProperty(page, "scrollBy");
    }
  };
}
