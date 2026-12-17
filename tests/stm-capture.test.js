"use strict";

const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const { once } = require("node:events");
const http = require("node:http");
const test = require("node:test");
const { createCaptureHandler } = require("../backend/stm-capture");

function basic(key, user = "stm") {
  return "Basic " + Buffer.from(`${user}:${key}`).toString("base64");
}

function hash(key) {
  return createHash("sha256").update(key).digest("hex");
}

async function fixture(t, { tickMs = 1000 } = {}) {
  const writeKey = randomBytes(16).toString("hex");
  const readKey = randomBytes(16).toString("hex");
  let time = Date.now();
  const expiresAt = time + 60 * 60 * 1000;
  const server = http.createServer(createCaptureHandler({
    writeHash: hash(writeKey), readHash: hash(readKey), expiresAt, now: () => time,
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/stm-test`;
  const viewUrl = url + "/view/";
  async function post(body, headers = {}) {
    const response = await fetch(url, {
      method: "POST", headers: { "X-STM-Key": writeKey, ...headers }, body, duplex: "half",
    });
    time += tickMs;
    return response;
  }
  const view = (query = "") => fetch(viewUrl + query, { headers: { Authorization: basic(readKey) } });
  return {
    url, viewUrl, writeKey, readKey, post, view, startedAt: time,
    advance(ms) { time += ms; },
    expire() { time = expiresAt; },
  };
}

test("STM capture requires separate key hashes and a lifetime of at most 24 hours", () => {
  const start = Date.now();
  const config = {
    readHash: hash(randomBytes(16)), writeHash: hash(randomBytes(16)),
    now: () => start, expiresAt: start + 86_400_000,
  };
  assert.doesNotThrow(() => createCaptureHandler(config));
  for (const invalid of [
    { readHash: undefined }, { writeHash: "bad" }, { writeHash: config.readHash },
    { expiresAt: start }, { expiresAt: config.expiresAt + 1 }, { expiresAt: NaN },
  ]) {
    assert.throws(() => createCaptureHandler({ ...config, ...invalid }), /Invalid STM/);
  }
});

test("STM accepts raw bytes, replies with OK and shows only the payload and its metadata", async (t) => {
  const f = await fixture(t);
  const text = '{"sensor": "Температура"';
  const response = await f.post(text, {
    "Content-Type": "application/json",
    "X-Real-IP": "192.0.2.30",
    "X-Forwarded-For": "203.0.113.1",
    Authorization: "Bearer hidden-field",
    Cookie: "session=hidden-field",
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/plain\b/i);
  assert.equal(response.headers.get("content-length"), "2");
  assert.equal(await response.text(), "OK");
  assert.equal((await f.post(Buffer.from([0, 255, 1]))).status, 200);
  assert.equal((await f.post(Buffer.alloc(0))).status, 200);

  const view = await f.view();
  assert.equal(view.status, 200);
  assert.match(view.headers.get("content-type"), /^text\/plain\b/i);
  assert.equal(view.headers.get("x-content-type-options"), "nosniff");
  assert.match(view.headers.get("cache-control"), /no-store/);
  assert.equal(view.headers.get("refresh"), "5");
  const report = await view.text();
  for (const value of [new Date(f.startedAt).toISOString(), "192.0.2.30", "application/json", text]) {
    assert.ok(report.includes(value), `Missing ${value}`);
  }
  assert.match(report, new RegExp(`\\b${Buffer.byteLength(text)} bytes\\b`));
  assert.match(report, /00 ff 01/i);
  assert.match(report, /binary data, see HEX/);
  assert.doesNotMatch(report, /\ufffd/);
  assert.match(report, /\b0 bytes\b/);
  assert.doesNotMatch(report, /hidden-field|203\.0\.113\.1/);
  assert.ok(!report.includes(f.writeKey) && !report.includes(f.readKey));
});

test("STM paused viewer requires credentials and keeps a stable page for copying data", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.post("line1\nline2\u001b[2J")).status, 200);
  const query = "?pause=1";
  const denied = await fetch(f.viewUrl + query);
  assert.equal(denied.status, 401);
  assert.doesNotMatch(await denied.text(), /line1/);
  const paused = await f.view(query);
  assert.equal(paused.status, 200);
  assert.equal(paused.headers.has("refresh"), false);
  assert.match(paused.headers.get("cache-control"), /no-store/);
  const report = await paused.text();
  assert.match(report, /line1/);
  assert.doesNotMatch(report, /\u001b/);
  assert.match(report, /0a 6c 69 6e 65 32 1b 5b 32 4a/i);
});

test("STM only accepts the write key and requires separate viewer credentials", async (t) => {
  const f = await fixture(t);
  assert.equal((await fetch(f.url, { method: "POST", body: "refused" })).status, 403);
  assert.equal((await f.post("refused", { "X-STM-Key": f.readKey })).status, 403);
  assert.equal((await f.post("accepted-sample")).status, 200);
  for (const headers of [
    {}, { "X-STM-Key": f.writeKey }, { Authorization: basic(f.writeKey) },
    { Authorization: basic(f.readKey, "other") },
  ]) {
    const response = await fetch(f.viewUrl, { headers });
    assert.equal(response.status, 401);
    assert.match(response.headers.get("www-authenticate"), /^Basic\b/i);
    assert.doesNotMatch(await response.text(), /accepted-sample/);
  }
  assert.doesNotMatch(await (await f.view()).text(), /refused/);
  for (const [url, method] of [[f.url, "GET"], [f.viewUrl, "POST"], [f.url + "/unknown", "GET"]]) {
    const response = await fetch(url, {
      method, headers: { "X-STM-Key": f.writeKey, Authorization: basic(f.readKey) },
    });
    assert.ok([404, 405].includes(response.status));
    assert.doesNotMatch(await response.text(), /accepted-sample/);
  }
});

test("STM enforces the byte limit for fixed and chunked requests without saving partial bodies", async (t) => {
  const f = await fixture(t);
  const valid = "я".repeat(4096);
  assert.equal((await f.post(valid)).status, 200);
  assert.equal((await f.post("oversize" + valid)).status, 413);
  async function* chunks() {
    yield Buffer.from("partial");
    yield Buffer.alloc(8192 - 7);
    yield Buffer.of(1);
  }
  assert.equal((await f.post(chunks())).status, 413);
  const report = await (await f.view()).text();
  assert.ok(report.includes(valid));
  assert.doesNotMatch(report, /oversize|partial/);
});

test("STM caps uploads at 10 per second while keeping the viewer available", async (t) => {
  const f = await fixture(t, { tickMs: 0 });
  for (let i = 0; i < 10; i++) assert.equal((await f.post("sample")).status, 200);
  f.advance(999);
  assert.equal((await f.post("throttled")).status, 429);
  const view = await f.view();
  assert.equal(view.status, 200);
  assert.doesNotMatch(await view.text(), /throttled/);
  f.advance(1);
  assert.equal((await f.post("next-window")).status, 200);
});

test("STM retains only the last 20 messages and disables both routes at expiration", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i <= 20; i++) {
    assert.equal((await f.post(`packet-${i}!`)).status, 200);
  }
  const report = await (await f.view()).text();
  assert.doesNotMatch(report, /packet-0!/);
  for (let i = 1; i <= 20; i++) assert.ok(report.includes(`packet-${i}!`));
  f.expire();
  assert.equal((await f.post("too-late")).status, 404);
  const view = await f.view();
  assert.equal(view.status, 404);
  assert.doesNotMatch(await view.text(), /packet-|too-late/);
});
