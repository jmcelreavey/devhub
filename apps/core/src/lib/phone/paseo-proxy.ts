import { createServer } from "node:http";
import WebSocket, { WebSocketServer } from "ws";
import { sendResponse, webRequest } from "../../http/server";
import { paseoUrl, paseoWebOrigin } from "../paseo/client";
import type { PhoneGate } from "./sessions";

/** Paseo keeps its own origin so its web assets and reconnecting sockets work unchanged. */
export function createPhonePaseoProxy(origin: string, gate: PhoneGate) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
  let closing = false;
  const server = createServer((incoming, outgoing) => {
    const controller = new AbortController();
    outgoing.on("close", () => controller.abort());
    void (async () => {
      try {
        const checked = await gate(webRequest(incoming, controller.signal, origin));
        if (checked instanceof Response) { await sendResponse(checked, outgoing, incoming.method === "HEAD"); return; }
        const url = new URL(checked.url);
        const target = new URL(`${url.pathname}${url.search}`, paseoWebOrigin());
        const headers = new Headers(checked.headers);
        for (const name of ["host", "connection", "content-length", "upgrade"]) headers.delete(name);
        if (headers.has("origin")) headers.set("origin", target.origin);
        const upstream = await fetch(target, { method: checked.method, headers, body: checked.body, redirect: "manual", signal: AbortSignal.any([checked.signal, AbortSignal.timeout(30_000)]), ...(checked.body ? { duplex: "half" } : {}) } as RequestInit);
        const resultHeaders = new Headers(upstream.headers);
        for (const name of ["content-encoding", "content-length", "transfer-encoding", "connection"]) resultHeaders.delete(name);
        const location = resultHeaders.get("location");
        if (location) { const redirect = new URL(location, target); if (redirect.origin === target.origin) resultHeaders.set("location", origin + redirect.pathname + redirect.search + redirect.hash); }
        await sendResponse(new Response(upstream.body, { status: upstream.status, headers: resultHeaders }), outgoing, checked.method === "HEAD");
      } catch (error) {
        if (outgoing.destroyed) return;
        if (outgoing.headersSent) outgoing.destroy();
        else outgoing.writeHead(error instanceof URIError ? 400 : 502).end("Paseo is unavailable. Check its connection on your Mac.");
      }
    })();
  });
  server.on("upgrade", (incoming, socket, head) => {
    void (async () => {
      try {
        const request = webRequest(incoming, AbortSignal.timeout(5_000), origin);
        if (new URL(request.url).pathname !== new URL(paseoUrl()).pathname || request.headers.get("origin") !== origin || await gate(request) instanceof Response || closing) {
          socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"); return;
        }
        sockets.handleUpgrade(incoming, socket, head, client => {
          const protocols = incoming.headers["sec-websocket-protocol"]?.split(",").map(value => value.trim()).filter(Boolean);
          const upstream = new WebSocket(paseoUrl(), protocols, { headers: { Origin: paseoWebOrigin() }, handshakeTimeout: 5_000, maxPayload: 16 * 1024 * 1024 });
          const pending: Array<{ data: WebSocket.RawData; binary: boolean }> = [];
          let pendingBytes = 0;
          const stop = () => { client.close(1011, "Paseo connection closed"); upstream.close(); };
          client.on("message", (data, binary) => {
            if (upstream.readyState === WebSocket.OPEN) {
              if (upstream.bufferedAmount > 8 * 1024 * 1024) { stop(); return; }
              upstream.send(data, { binary });
            } else if (upstream.readyState === WebSocket.CONNECTING) {
              pendingBytes += Array.isArray(data) ? data.reduce((sum, item) => sum + item.byteLength, 0) : data.byteLength;
              if (pendingBytes > 1024 * 1024) { stop(); return; }
              pending.push({ data, binary });
            }
          });
          upstream.on("open", () => { for (const message of pending) upstream.send(message.data, { binary: message.binary }); pending.length = 0; });
          upstream.on("message", (data, binary) => {
            if (client.readyState !== WebSocket.OPEN) return;
            if (client.bufferedAmount > 8 * 1024 * 1024) { stop(); return; }
            client.send(data, { binary });
          });
          client.on("close", () => upstream.close());
          upstream.on("close", (code, reason) => {
            // An interrupted daemon connection must stay distinguishable from a normal close.
            client.close([1005, 1006, 1015].includes(code) ? 1011 : code, reason);
          });
          client.on("error", stop); upstream.on("error", stop);
        });
      } catch { socket.destroy(); }
    })();
  });
  const close = server.close;
  server.close = function closePhoneProxy(callback) {
    if (!closing) {
      closing = true;
      // HTTP shutdown leaves upgraded sockets open, which would prevent revocation finishing.
      for (const client of sockets.clients) client.terminate();
      sockets.close();
    }
    close.call(this, callback);
    return this;
  };
  return server;
}
