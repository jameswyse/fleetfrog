const start = new URL("./start.js", import.meta.url);
start.search = new URL(import.meta.url).search;

try {
  await import(start.href);
} catch (cause) {
  const error = new Error("The chat viewer could not load its files", { cause });
  error.name = "ChatViewerDownloadError";
  throw error;
}
