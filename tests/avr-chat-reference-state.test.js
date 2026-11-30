"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const references = require("../backend/avr-reference-state");
const chat = require("../public/avr-project-chat");
const contract = require("../backend/avr-conversation-contract");

function state(marker = "source") {
  return { version: 1, materialVersion: "a".repeat(40), mcu: "ATtiny1624", packageName: "SOIC-14",
    specificationHash: "b".repeat(64), sources: [{ documentId: `Hardware/${marker}.md`, sectionId: "Operation",
      page: 0, sha256: "c".repeat(64) }] };
}

function node(id, parentId, role = "assistant", referenceState = state(id)) {
  return { id, parentId, role, content: `Keep ${id}`, createdAt: Number(id.match(/\d+/)?.[0] || 1), status: "complete",
    ...(role === "assistant" ? { referenceState } : { requestSource: "message" }) };
}

function collection(messages = [node("user-1", null, "user"), node("answer-1", "user-1")]) {
  const activeLeafId = messages.at(-1)?.id || null;
  return { schemaVersion: 6, activeThreadId: "chat", threads: [{ id: "chat", title: "Project", titleMode: "manual",
    draft: "Keep the draft", messages, activeLeafId,
    selectedChildIds: chat.activeMessages({ messages, activeLeafId }).map(message => message.id) }] };
}

function fullState() {
  const value = state();
  value.sources = Array.from({ length: references.LIMITS.sources }, (_, index) => ({
    documentId: `${index}-` + "d".repeat(64), sectionId: "s".repeat(230), page: 0, sha256: "c".repeat(64),
  }));
  let padding = references.LIMITS.stateBytes - Buffer.byteLength(JSON.stringify(value));
  assert.ok(padding >= 0);
  for (const source of value.sources) {
    const added = Math.min(padding, 1000 - source.sectionId.length);
    source.sectionId += "s".repeat(added);
    padding -= added;
  }
  assert.equal(padding, 0);
  return value;
}

test("bounded source pointers round-trip through the same browser and account validators", () => {
  assert.deepEqual(chat.REFERENCE_LIMITS, contract.REFERENCE_LIMITS);
  const value = collection();
  assert.deepEqual(chat.normalize(value), value);
  assert.equal(contract.validateStoredConversation(value), value);
  const original = state();
  const normalized = contract.normalizeChatInput({ message: "Continue", history: [], referenceHistory: [original] });
  assert.deepEqual(normalized.referenceHistory, [state()]);
  normalized.referenceHistory[0].sources[0].documentId = "Changed copy";
  assert.equal(original.sources[0].documentId, "Hardware/source.md");
  const legacy = collection();
  legacy.schemaVersion = 5;
  delete legacy.threads[0].messages[1].referenceState;
  contract.validateStoredConversation(legacy);
  assert.deepEqual(chat.normalize(legacy).threads, legacy.threads);
});

test("invalid optional state is discarded on restore without losing messages or branches", () => {
  const changes = [
    value => { value.version = 2; },
    value => { value.sources[0].sha256 = "unverified"; },
    value => { value.sources[0].text = "Raw reference text is not stored here."; },
    value => { value.sources[0].page = -1; },
    value => { value.sources[0].documentId = "\0"; },
    value => { value.sources.push(structuredClone(value.sources[0])); },
    value => { value.specificationHash = "x".repeat(64); },
    value => { value.sources = Array.from({ length: 17 }, (_, index) => ({ ...value.sources[0], page: index })); },
  ];
  for (const change of changes) {
    const value = collection(), record = value.threads[0].messages[1];
    change(record.referenceState);
    assert.equal(references.normalize(record.referenceState), null);
    assert.throws(() => contract.validateStoredConversation(value), /reference state/);
    const restored = chat.normalize(value);
    assert.equal(restored.threads[0].messages[1].referenceState, undefined);
    assert.deepEqual(restored.threads[0].messages.map(({ id, parentId, content }) => ({ id, parentId, content })),
      value.threads[0].messages.map(({ id, parentId, content }) => ({ id, parentId, content })));
    assert.equal(restored.threads[0].draft, "Keep the draft");
    contract.validateStoredConversation(restored);
    assert.throws(() => contract.normalizeChatInput({ message: "Continue", referenceHistory: [record.referenceState] }), /reference history/);
  }
});

test("reference history follows only the requested branch and excludes incomplete or user records", () => {
  const messages = [node("user-1", null, "user"), node("answer-1", "user-1"),
    node("user-2", "answer-1", "user"), node("answer-2", "user-2"),
    node("user-3", "answer-1", "user"), node("answer-3", "user-3")];
  const value = chat.normalize(collection(messages)), thread = value.threads[0];
  assert.deepEqual(chat.referenceHistory(chat.activeMessages(thread)).map(item => item.sources[0].documentId),
    ["Hardware/answer-1.md", "Hardware/answer-3.md"]);
  assert.deepEqual(chat.referenceHistory(chat.activeMessages(thread, "answer-1")).map(item => item.sources[0].documentId),
    ["Hardware/answer-1.md"], "retry/edit ancestry excludes the answer being replaced and its alternatives");
  const candidate = node("pending", null);
  candidate.status = "pending";
  const failed = { ...node("failed", "pending"), status: "error" };
  const user = { ...node("forged-user", "failed", "user"), referenceState: state("forged") };
  assert.deepEqual(chat.referenceHistory([candidate, failed, user]), []);
  const restored = chat.normalize(collection([candidate, failed, user]));
  assert.ok(restored.threads[0].messages.every(message => !message.referenceState));
});

test("source metadata has separate budgets and never evicts saved chat content", () => {
  const large = fullState();
  assert.equal(Buffer.byteLength(JSON.stringify(large)), references.LIMITS.stateBytes);
  assert.ok(references.normalize(large));
  const recent = Array.from({ length: 8 }, (_, index) => node(`answer-${index}`, null, "assistant", structuredClone(large)));
  const history = chat.referenceHistory(recent);
  assert.equal(history.length, 3, "array delimiters also count toward the 32 KiB request budget");
  contract.normalizeChatInput({ message: "Continue", referenceHistory: history });
  assert.throws(() => contract.normalizeChatInput({ message: "Continue", referenceHistory: recent.map(item => item.referenceState) }), /reference history/);
  const nearContentLimit = collection(recent.map(message => ({ ...message, content: "x".repeat(32600) })));
  contract.validateStoredConversation(nearContentLimit);
  const value = collection();
  value.threads = Array.from({ length: 8 }, (_, threadIndex) => ({ ...value.threads[0], id: `chat-${threadIndex}`,
    messages: Array.from({ length: 12 }, (_, index) => node(`answer-${threadIndex * 12 + index}`, null, "assistant", structuredClone(large))),
    activeLeafId: `answer-${threadIndex * 12 + 11}`, selectedChildIds: [`answer-${threadIndex * 12 + 11}`] }));
  value.activeThreadId = "chat-0";
  assert.throws(() => contract.validateStoredConversation(value), /reference history exceeds/);
  const restored = chat.normalize(value);
  assert.equal(restored.threads.reduce((total, thread) => total + thread.messages.length, 0), 96);
  assert.ok(!restored.threads[0].messages[0].referenceState);
  assert.ok(restored.threads.at(-1).messages.at(-1).referenceState);
  contract.validateStoredConversation(restored);
});
