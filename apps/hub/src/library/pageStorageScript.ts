import { pageStorageLimit, type PageEntries } from "@fleetfrog/protocol/library/pageStorage";

export function withPageStorage(
  html: string,
  item: string,
  { entries, revision }: { entries: PageEntries; revision: number },
) {
  const initial = JSON.stringify(entries).replaceAll("<", "\\u003c");
  const source = JSON.stringify(html).replaceAll("<", "\\u003c");

  return `<!doctype html>
  <body style="color-scheme:light dark;margin:0;display:grid;place-items:center;min-height:100vh;font:14px system-ui">
  <div role="status">Loading page…</div>
  <script>(() => {
    const values = new Map(${initial});
    const retry = new Set();
    const { port1, port2 } = new MessageChannel();
    const send = port1.postMessage.bind(port1);
    const storage = {
      get length() { return values.size; },
      key(index) { return Array.from(values.keys())[index >>> 0] ?? null; },
      getItem(key) { return values.get(String(key).toWellFormed()) ?? null; },
      setItem(key, value) {
        key = String(key).toWellFormed();
        value = String(value).toWellFormed();
        if (values.get(key) === value && !retry.has(key)) return;
        const next = new Map(values).set(key, value);
        if (new TextEncoder().encode(JSON.stringify([...next])).length > ${pageStorageLimit}) {
          send({ _tag: "Full" });
          throw new DOMException("Page storage is full", "QuotaExceededError");
        }
        retry.delete(key);
        values.set(key, value);
        send({ _tag: "Set", key, value });
      },
      removeItem(key) {
        key = String(key).toWellFormed();
        retry.delete(key);
        if (values.delete(key)) send({ _tag: "Remove", key });
      },
      clear() {
        retry.clear();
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
    port1.onmessage = ({ data }) => {
      port1.onmessage = ({ data: key }) => { if (values.has(key)) retry.add(key); };
      if (data === "reload") {
        location.reload();
        return;
      }
      document.open();
      document.write(${source});
      document.close();
    };
    parent.postMessage({
      type: "fleetfrog-page-storage", item: ${JSON.stringify(item)}, revision: ${revision}
    }, new URL(location.href).origin, [port2]);
  })();</script>`;
}
