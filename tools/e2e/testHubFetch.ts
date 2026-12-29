const fetchLocal = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);

  if (url.href === "https://api.github.com/users/gardener") {
    return Promise.resolve(
      Response.json({ login: "Gardener", node_id: "gardener-id", type: "User" }),
    );
  }

  if (url.hostname !== "127.0.0.1") {
    return Promise.reject(new Error("The test hub can only fetch local fixtures."));
  }

  return fetchLocal(input, init);
};
