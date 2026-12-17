"use strict";

// Standalone, short-lived bench diagnostic. Never load it into a site service.
const { isUtf8 } = require("node:buffer");
const { createHash, timingSafeEqual } = require("node:crypto");
const { chmodSync } = require("node:fs");
const http = require("node:http");
const { isIP } = require("node:net");

const MAX_BYTES = 8192;
const MAX_RECORDS = 20;
const DAY = 86_400_000;
const INGEST = "/api/stm-test";
const VIEW = INGEST + "/view/";

function matches(key, hash) {
  if (typeof key !== "string" || !/^[a-f0-9]{32}$/.test(key)) return false;
  return timingSafeEqual(createHash("sha256").update(key).digest(), hash);
}

function readerKey(authorization) {
  const match = /^Basic ([a-z0-9+/]+={0,2})$/i.exec(authorization || "");
  if (!match) return null;
  const credentials = Buffer.from(match[1], "base64").toString("utf8");
  return credentials.startsWith("stm:") ? credentials.slice(4) : null;
}

// Keep one line per field even if an arbitrary payload contains terminal controls.
function printable(value) {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g,
    (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

function formatRecord({ number, at, address, type, body }) {
  return [
    "#" + number + "   " + at + "   " + address + "   " + body.length + " bytes",
    "Content-Type: " + printable(type),
    "UTF-8: " + (isUtf8(body) ? printable(body.toString("utf8")) : "[binary data, see HEX]"),
    "HEX: " + (body.toString("hex").match(/../g) || []).join(" "),
  ].join("\n");
}

function createCaptureHandler({ writeHash, readHash, expiresAt, now = Date.now }) {
  const remaining = expiresAt - now();
  if (![writeHash, readHash].every((hash) => typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash)) ||
      writeHash === readHash || !Number.isSafeInteger(expiresAt) || remaining <= 0 || remaining > DAY) {
    throw new Error("Invalid STM capture credentials or expiry.");
  }
  const writer = Buffer.from(writeHash, "hex");
  const reader = Buffer.from(readHash, "hex");
  const records = [];
  let serial = 0;
  let windowStart = now();
  let posts = 0;

  return (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    function send(status, text) {
      res.statusCode = status;
      res.setHeader("Content-Length", Buffer.byteLength(text));
      res.end(text);
    }
    if (now() >= expiresAt) return send(404, "Not found");
    if (req.method === "GET" && (req.url === VIEW || req.url === VIEW + "?pause=1")) {
      if (!matches(readerKey(req.headers.authorization), reader)) {
        res.setHeader("WWW-Authenticate", 'Basic realm="STM diagnostic"');
        return send(401, "Authentication required");
      }
      const live = req.url === VIEW;
      if (live) res.setHeader("Refresh", "5");
      const heading = "STM POST   |   " + serial + " received   |   Latest 20   |   " +
        (live ? "Refresh 5s (add ?pause=1 to pause)" : "Paused") + "\n" +
        "Ends " + new Date(expiresAt).toISOString() + "\n\n";
      return send(200, heading + (records.map(formatRecord).join("\n\n") || "Waiting for POST..."));
    }
    if (req.method !== "POST" || req.url !== INGEST) return send(404, "Not found");
    if (!matches(req.headers["x-stm-key"], writer)) return send(403, "Forbidden");
    if (Number(req.headers["content-length"]) > MAX_BYTES) return send(413, "Payload too large");
    const time = now();
    if (time - windowStart >= 1000) {
      windowStart = time;
      posts = 0;
    }
    if (++posts > 10) return send(429, "Slow down");

    const chunks = [];
    let size = 0;
    req.on("error", () => res.destroy());
    req.on("data", (chunk) => {
      if (size > MAX_BYTES) return;
      size += chunk.length;
      if (size > MAX_BYTES) return send(413, "Payload too large");
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (res.writableEnded || !req.complete) return;
      const at = now();
      if (at >= expiresAt) return send(404, "Not found");
      const address = req.headers["x-real-ip"];
      records.unshift({
        number: ++serial,
        at: new Date(at).toISOString(),
        address: isIP(address) ? address : req.socket.remoteAddress,
        type: (req.headers["content-type"] || "").slice(0, 160),
        body: Buffer.concat(chunks, size),
      });
      if (records.length > MAX_RECORDS) records.pop();
      send(200, "OK");
    });
  };
}

if (require.main === module) {
  const socket = "/run/uartdebug-stm/capture.sock";
  const handler = createCaptureHandler({
    writeHash: process.env.STM_WRITE_HASH,
    readHash: process.env.STM_READ_HASH,
    expiresAt: Date.now() + DAY,
  });
  const server = http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, handler);
  server.maxConnections = 16;
  server.listen(socket, () => chmodSync(socket, 0o660));
  setTimeout(() => process.exit(0), DAY).unref();
}

module.exports = { createCaptureHandler };
