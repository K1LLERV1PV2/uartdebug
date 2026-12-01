"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { createEvidenceContext, specificationHash } = require("../backend/avr-ai-evidence");
const { createDocumentationLookup, DOCUMENT_ROOTS } = require("../backend/avr-documentation-lookup");

function fixture() {
  const text = "# USART\n" + "Timing reference text.\n".repeat(60) + "Required tail fact.\n";
  const document = { id: "Hardware_References/USART.md", title: "USART", text,
    sha256: createHash("sha256").update(text).digest("hex") };
  const knowledge = { version: "a".repeat(40), documents: [document] };
  const input = { mcu: "ATtiny1624", packageName: "SOIC-14", canvas: { markdown: "# UartEcho\nTask." } };
  const lookup = createDocumentationLookup({ knowledge, enabled: false });
  return { document, knowledge, input, lookup,
    read: { operation: "read", documentId: document.id, sectionId: "", page: 0 } };
}

test("a shortened search never suppresses the unseen tail of a later authoritative read", async () => {
  const f = fixture();
  const evidence = createEvidenceContext(f);
  const found = evidence.present(await evidence.read({ operation: "search", query: "USART" }));
  const candidate = found.materialResults[0];
  assert.ok(Buffer.byteLength(candidate.text) <= 700);
  assert.ok(!candidate.text.includes("Required tail fact"));
  const source = await evidence.read(f.read);
  assert.equal(evidence.present(source).results[0].text, f.document.text);
  assert.equal(evidence.present(source).results[0].alreadyProvided, true);
  assert.equal(source.results[0].text, f.document.text);
});

test("state follows the resulting specification and rehydrates exact pinned text after reload", async () => {
  const f = fixture();
  const evidence = createEvidenceContext(f);
  await evidence.read(f.read);
  const updated = "# UartEcho\nUpdated task.\n";
  const state = evidence.state(updated);
  assert.equal(state.specificationHash, specificationHash(updated));
  const next = createEvidenceContext({ ...f, input: { ...f.input,
    canvas: { markdown: updated.replaceAll("\n", "\r\n") }, referenceHistory: [state] } });
  const restored = await next.restore();
  assert.equal(restored.results[0].results[0].text, f.document.text);
  assert.deepEqual(restored.availableSources, state.sources);
  for (const invalid of [
    { ...state, materialVersion: "b".repeat(40) }, { ...state, mcu: "ATtiny1627" },
    { ...state, packageName: "VQFN-20" }, { ...state, specificationHash: "0".repeat(64) },
    { ...state, sources: [{ ...state.sources[0], sha256: "0".repeat(64) }] },
  ]) {
    const context = createEvidenceContext({ ...f, input: { ...f.input, canvas: { markdown: updated }, referenceHistory: [invalid] } });
    assert.equal(await context.restore(), null);
  }
});

test("rehydration discards stale selectors, invented files and invalid repository pages", async () => {
  const f = fixture();
  const evidence = createEvidenceContext(f);
  await evidence.read(f.read);
  const state = evidence.state();
  state.sources.push({ ...state.sources[0], sectionId: "Missing heading" },
    { ...state.sources[0], documentId: "../../secrets" }, { ...state.sources[0], page: 1 });
  const next = createEvidenceContext({ ...f, input: { ...f.input, referenceHistory: [state] } });
  assert.equal((await next.restore()).availableSources.length, 1);
});

test("state-dependent lookup failures are retried after their prerequisite search", async () => {
  const f = fixture();
  const evidence = createEvidenceContext(f);
  const args = { operation: "external", query: "USART alternate timing",
    gap: "The local source does not document the needed operating condition.", url: DOCUMENT_ROOTS[0] + "index.html" };
  assert.equal((await evidence.read(args)).code, "local_documentation_first");
  await evidence.read({ operation: "search", query: args.query });
  assert.equal((await evidence.read(args)).code, "documentation_unavailable");
});
