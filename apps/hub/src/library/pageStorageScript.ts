import { pageStorageLimit, type PageEntries } from "@fleetfrog/protocol/library/pageStorage";

export function withPageStorage(html: string, item: string, entries: PageEntries) {
  const initial = JSON.stringify(entries).replaceAll("<", "\\u003c");
  const source = JSON.stringify(html).replaceAll("<", "\\u003c");

  return `<!doctype html>
  <body style="color-scheme:light dark;margin:0;display:grid;place-items:center;min-height:100vh;font:14px system-ui">
  <div role="status">Loading page…</div>
  <script>(() => {
    const values = new Map(${initial});
    const send = (change, ports = []) => parent.postMessage({
      type: "fleetfrog-page-storage", item: ${JSON.stringify(item)}, change
    }, new URL(location.href).origin, ports);
    const storage = {
      get length() { return values.size; },
      key(index) { return Array.from(values.keys())[index >>> 0] ?? null; },
      getItem(key) { return values.get(String(key).toWellFormed()) ?? null; },
      setItem(key, value) {
        key = String(key).toWellFormed();
        value = String(value).toWellFormed();
        if (values.get(key) === value) return;
        const next = new Map(values).set(key, value);
        if (new TextEncoder().encode(JSON.stringify([...next])).length > ${pageStorageLimit}) {
          send({ _tag: "Full" });
          throw new DOMException("Page storage is full", "QuotaExceededError");
        }
        values.set(key, value);
        send({ _tag: "Set", key, value });
      },
      removeItem(key) {
        key = String(key).toWellFormed();
        if (values.delete(key)) send({ _tag: "Remove", key });
      },
      clear() {
        values.clear();
        send({ _tag: "Clear" });
      }
    };
    Object.defineProperty(window, "localStorage", { value: new Proxy({}, {
      get: (target, key) => Object.hasOwn(storage, key) ? storage[key] : values.get(key) ?? target[key],
      set: (_, key, value) => { storage.setItem(key, value); return true; },
      deleteProperty: (_, key) => { storage.removeItem(key); return true; },
      has: (_, key) => key in storage || values.has(key),
      ownKeys: () => [...values.keys()],
      getOwnPropertyDescriptor: (_, key) => values.has(key)
        ? { value: values.get(key), configurable: true, enumerable: true, writable: true }
        : undefined
    }) });
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => {
      port1.close();
      if (data === "reload") {
        location.reload();
        return;
      }
      document.open();
      document.write(${source});
      document.close();
    };
    send({ _tag: "Open", started: performance.timeOrigin }, [port2]);
  })();</script>`;
}
