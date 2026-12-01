const http = require("node:http");
const { createVaspPair } = require("./travel-rule");

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

function respond(response, status, body) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function createVaspService({ keys, receipts, seenMessageIds = [] }) {
  const pair = createVaspPair({ keys, receipts, seenMessageIds });

  async function handle(request, response) {
    const url = new URL(request.url, "http://localhost");
    if (request.method === "GET" && url.pathname === "/health") {
      return respond(response, 200, { ok: true, service: "agentpay-vasp" });
    }
    if (request.method === "POST" && url.pathname === "/vasp-a/prepare") {
      const fields = await readJson(request);
      return respond(response, 200, pair.prepare(fields));
    }
    if (request.method === "POST" && url.pathname === "/vasp-b/receive") {
      const envelope = await readJson(request);
      return respond(response, 200, pair.receive(envelope));
    }
    const receiptMatch = url.pathname.match(/^\/vasp-b\/receipt\/([^/]+)$/);
    if (request.method === "GET" && receiptMatch) {
      const receipt = pair.getReceipt(decodeURIComponent(receiptMatch[1]));
      return receipt
        ? respond(response, 200, receipt)
        : respond(response, 404, { error: "RECEIPT_NOT_FOUND" });
    }
    return respond(response, 404, { error: "NOT_FOUND" });
  }

  return { handle, pair };
}

function startVaspService({ port = 3100, keys, receipts, seenMessageIds }) {
  const service = createVaspService({ keys, receipts, seenMessageIds });
  const server = http.createServer((request, response) => {
    service.handle(request, response).catch((error) => {
      respond(response, 500, { error: "INTERNAL_ERROR", message: error.message });
    });
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`AgentPay VASP service listening at http://127.0.0.1:${port}`);
  });
  return server;
}

module.exports = { createVaspService, startVaspService };
