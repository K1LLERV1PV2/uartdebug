"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("../public/ui-annotations");
const reference = () => ({ source: { kind: "code", projectId: "blink", file: "Blink.c", label: "Code · Blink.c", fromLine: 2, toLine: 4 },
  quote: "> **Annotation: example**\nComment: keep this\n```c\nconst char *s = \"<&>\";\n```", comment: "Вопрос\n\n> текст\nComment: unchanged" });

test("annotation drafts round-trip arbitrary multiline quotes and comments without changing ordinary drafts", () => {
  const items = [reference(), { source: { kind: "description", label: "Description" }, quote: "😀 é 中文", comment: "" }];
  const text = "A normal message\n\n> **Annotation: ordinary blockquote**\n> keep it";
  assert.deepEqual(api.decode(api.encode(items, text)), { annotations: items, text });
  assert.equal(api.encode([], text), text);
  assert.deepEqual(api.decode(text), { annotations: [], text });
  const invalid = '<!-- uartdebug-draft-annotations:v1 -->\n{"annotations":[]';
  assert.deepEqual(api.decode(invalid), { annotations: [], text: invalid });
});

test("model messages contain readable snapshots and comments but no draft envelope or duplicate encoded metadata", () => {
  const item = reference();
  const message = api.message([item], "Explain this.");
  assert.ok(message.includes("> **Source: Code · Blink.c**\n>\n> ````c\n> > **Annotation: example**"));
  assert.ok(message.includes("Вопрос\n\n> текст\nComment: unchanged\n\nExplain this."));
  assert.ok(!message.includes("uartdebug-draft"));
  assert.ok(!message.includes('"annotations"'));
  assert.equal(message.split("const char").length, 2);
});

test("literal snapshot fences exceed embedded backticks and preserve source newlines and indentation", () => {
  const quote = "# Heading\n**literal**\n<svg><text>literal</text></svg>\n````md\n  a > b\n````";
  const output = api.message([{ source: { kind: "description", label: "Description" }, quote, comment: "Keep it literal." }], "");
  assert.ok(output.includes("> `````text\n> # Heading\n> **literal**\n> <svg>"));
  assert.ok(output.includes("> ````md\n>   a > b\n> ````\n> `````\n\nKeep it literal."));
  const source = "int main(void) {\n  *ptr = 1;\n  return 0;\n}";
  assert.ok(api.message([{ source: { kind: "code", label: "Code" }, quote: source }], "").includes("> ```c\n> int main(void) {\n>   *ptr = 1;\n>   return 0;\n> }\n> ```"));
});

test("annotation count and byte limits reject additions instead of clipping message or JSON", () => {
  const item = reference();
  assert.throws(() => api.encode(Array(9).fill(item), "Keep my draft"), /up to 8/);
  assert.throws(() => api.encode([{ ...item, quote: "😀".repeat(1025) }], "Keep my draft"), /shorter fragment/);
  assert.throws(() => api.encode([item], "x".repeat(16 * 1024)), /16 KiB/);
  assert.throws(() => api.encode([{ ...item, comment: "я".repeat(1025) }], "Keep my draft"), /comment/);
  assert.throws(() => api.encode([{ ...item, source: { ...item.source, kind: "script" } }], "Keep my draft"));
  assert.throws(() => api.encode([{ ...item, source: { ...item.source, fromLine: -1 } }], "Keep my draft"));
  assert.deepEqual(api.decode(api.encode([item], "Keep my draft")).text, "Keep my draft");
});

test("transfer keeps UART open and initializes a one-use new tab without an opener", () => {
  const stored = new Map();
  let destination = null;
  const target = { opener: {}, sessionStorage: { setItem: (key, value) => stored.set(key, value) }, location: { replace: value => { destination = value; } } };
  let opened;
  const window = { crypto: { randomUUID: () => "11111111-1111-4111-8111-111111111111" }, open: (...args) => { opened = args; return target; } };
  api.transfer(window, reference());
  assert.deepEqual(opened, ["about:blank", "_blank"]);
  assert.equal(target.opener, null);
  assert.equal(destination, "/avr#annotation=11111111-1111-4111-8111-111111111111");
  assert.equal(stored.size, 1);
  assert.throws(() => api.transfer({ ...window, open: () => null }, reference()), /UART session has been kept open/);
});

test("transfer consumption validates nonce, expiry, source and consumes once", () => {
  const values = new Map(), token = "11111111-1111-4111-8111-111111111111";
  const location = { hash: "#annotation=" + token, pathname: "/avr", search: "" };
  const window = { location, history: { replaceState() { location.hash = ""; } },
    sessionStorage: { getItem: key => values.get(key), removeItem: key => values.delete(key) } };
  const put = at => { location.hash = "#annotation=" + token; values.set("uartdebug.annotation-transfer", JSON.stringify({ token, at, annotation: reference() })); };
  put(Date.now());
  assert.deepEqual(api.consume(window), reference());
  assert.equal(api.consume(window), null);
  put(Date.now() - 301000);
  assert.equal(api.consume(window), null);
  assert.equal(values.size, 0);
});
