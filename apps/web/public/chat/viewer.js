const start = new URL("./start.js", import.meta.url);
start.search = new URL(import.meta.url).search;

try {
  await import(start.href);
} catch (error) {
  dispatchEvent(new Event("fleetfrog:viewer-download-failed"));
  throw error;
}
