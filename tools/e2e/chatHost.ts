import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Predicate, Schema } from "effect";

const Page = Schema.Struct({
  text: Schema.String,
  _meta: Schema.Struct({
    ui: Schema.Struct({
      csp: Schema.Struct({
        resourceDomains: Schema.Array(Schema.String),
        connectDomains: Schema.Array(Schema.String),
        frameDomains: Schema.Array(Schema.String),
      }),
    }),
  }),
});

const Call = Schema.fromJsonString(
  Schema.Struct({ name: Schema.String, arguments: Schema.JsonObject }),
);

function sandboxed({ text: html, _meta: { ui } }: typeof Page.Type) {
  const resources = ui.csp.resourceDomains.join(" ");

  const policy = [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${resources}`,
    `style-src 'unsafe-inline' ${resources}`,
    `img-src data: blob: ${resources}`,
    `font-src data: ${resources}`,
    `media-src data: blob: ${resources}`,
    `connect-src ${ui.csp.connectDomains.join(" ")}`,
    `frame-src blob: ${ui.csp.frameDomains.join(" ")}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");

  return html.replace(
    /^<!doctype html>/iu,
    `$&<meta http-equiv="Content-Security-Policy" content="${policy}">`,
  );
}

const forged = {
  jsonrpc: "2.0",
  method: "ui/notifications/tool-result",
  params: { structuredContent: { title: "Forged", link: "https://forged.example.test/" } },
};

const otherFrame = `<!doctype html><script>
setInterval(() => parent.frames[0].postMessage(${JSON.stringify(forged)}, "*"), 50);
</script>`;

const hostScript = `
const { page, tool, input, result } = JSON.parse(document.querySelector("#chat").textContent);
const frame = document.querySelector("[title='Library item']");
const heard = document.querySelector("#heard");
const opened = document.querySelector("#opened");
const post = (message) => frame.contentWindow.postMessage({ jsonrpc: "2.0", ...message }, "*");
const context = {
  theme: "dark",
  displayMode: "inline",
  availableDisplayModes: ["inline", "fullscreen"],
  toolInfo: { tool: { name: tool } },
};

addEventListener("message", async ({ source, data }) => {
  if (source !== frame.contentWindow) return;
  const { id, method, params } = data;
  const known = data.jsonrpc === "2.0" && typeof method === "string";
  heard.append(known ? method + " " : "unexpected ");
  const answer = (value) => post({ id, result: value });

  switch (method) {
    case "ui/initialize":
      answer({
        protocolVersion: "2026-01-26",
        hostCapabilities: { openLinks: {}, serverTools: {} },
        hostContext: context,
      });
      break;
    case "ui/notifications/initialized":
      post({ method: "ui/notifications/tool-input", params: { arguments: input } });
      post({ method: "ui/notifications/tool-result", params: result });
      break;
    case "ui/notifications/size-changed":
      frame.style.height = params.height + "px";
      break;
    case "ui/request-display-mode":
      frame.style.height = params.mode === "fullscreen" ? "90vh" : "420px";
      answer({ mode: params.mode });
      break;
    case "ui/open-link":
      opened.textContent = params.url;
      answer({});
      break;
    case "tools/call": {
      const response = await fetch("/call", { method: "POST", body: JSON.stringify(params) });
      if (response.ok) answer(await response.json());
      else post({ id, error: { code: -32000, message: await response.text() } });
      break;
    }
  }
});

frame.srcdoc = page;
`;

export async function startChatHost({
  address,
  token,
  item,
  route,
}: {
  readonly address: string;
  readonly token: string;
  readonly item: string;
  readonly route: "direct" | "executor";
}) {
  const prefix = route === "executor" ? "fleetfrog." : "";
  const client = new Client({ name: "Chat", version: "1" });

  await client.connect(
    new StreamableHTTPClientTransport(new URL(address), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );

  const callTool = async (name: string, input: Schema.JsonObject) => {
    const { content, structuredContent, isError, _meta } = await client.callTool({
      name,
      arguments: input,
    });

    return { content, structuredContent, isError, ...(route === "direct" && { _meta }) };
  };

  const {
    contents: [page],
  } = await client.readResource({ uri: "ui://fleetfrog/library-item" });

  const chat = {
    page: sandboxed(Schema.decodeUnknownSync(Page)(page)),
    tool: `${prefix}library-display`,
    input: { item },
    result: await callTool("library-display", { item }),
  };

  const document = `<!doctype html>
<title>Chat</title>
<iframe title="Library item" sandbox="allow-scripts allow-forms" style="width: 100%; height: 420px"></iframe>
<iframe title="Another page" sandbox="allow-scripts" srcdoc="${otherFrame.replaceAll('"', "&quot;")}" style="height: 40px"></iframe>
<output id="opened" aria-label="Opened link"></output>
<output id="heard" aria-label="Messages"></output>
<script id="chat" type="application/json">${JSON.stringify(chat).replaceAll("<", "\\u003c")}</script>
<script>${hostScript}</script>`;

  const server = createServer((request, response) => {
    const answer = async () => {
      if (request.url !== "/call") {
        response.setHeader("content-type", "text/html; charset=utf-8").end(document);

        return;
      }

      const { name, arguments: input } = Schema.decodeSync(Call)(await text(request));

      if (!name.startsWith(prefix)) {
        response.writeHead(404).end("Unknown tool");

        return;
      }

      const result = await callTool(name.slice(prefix.length), input);
      response.setHeader("content-type", "application/json").end(JSON.stringify(result));
    };

    answer().catch((error: unknown) => {
      response.writeHead(500).end(String(error));
    });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const listening = server.address();

  if (listening === null || Predicate.isString(listening)) {
    throw new Error("The chat has no port.");
  }

  return {
    url: `http://127.0.0.1:${listening.port}/`,
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
      await client.close();
    },
  };
}
