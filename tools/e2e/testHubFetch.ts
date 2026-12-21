const fetchLocal = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);

  if (url.hostname !== "127.0.0.1") {
    return Promise.reject(new Error("The test hub can only fetch local fixtures."));
  }

  return fetchLocal(input, init);
};
