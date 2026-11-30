"use strict";

const { specificationHash } = require("../../backend/avr-ai-evidence");
const { test, expect } = require("playwright/test");

async function open(page) {
  await page.goto("/avr", { waitUntil: "load" });
  await page.waitForFunction(() => window.UartDebugAvrAiWorkspace && window.UartDebugProjectChat);
  await page.evaluate(async () => {
    const { project } = await (await fetch("/api/avr/ai/projects/motion-example")).json();
    await window.UartDebugAvrMiniProjects.install(project);
  });
}

async function send(page, text, responseNumber) {
  await page.locator("#projectChatInput").fill(text);
  await page.locator("#projectChatSendBtn").click();
  await expect(page.locator('.project-chat-message[data-role="assistant"]').last())
    .toContainText(`Reference reply ${responseNumber}`);
  await expect(page.locator("#projectChatSendBtn")).toHaveAttribute("aria-label", "Send message");
}

async function mockReplies(page, received, { updateSpecification = false } = {}) {
  await page.route("**/api/avr/ai/chat", async route => {
    const input = route.request().postDataJSON();
    received.push(input);
    const number = received.length;
    const markdown = updateSpecification && number === 1
      ? input.canvas.markdown + "\n\n## Hardware reference\nApproved UART settings.\n" : input.canvas.markdown;
    const referenceState = { version: 1, materialVersion: "a".repeat(40), mcu: input.mcu,
      packageName: input.packageName, specificationHash: specificationHash(markdown),
      sources: [{ documentId: `Hardware/reference-${number}.md`, sectionId: "Operation", page: 0, sha256: "c".repeat(64) }] };
    await route.fulfill({ json: { ok: true, kind: updateSpecification && number === 1 ? "canvas" : "chat",
      stage: updateSpecification && number === 1 ? "analyze" : "chat", baseRevision: input.canvas.revision,
      ...(updateSpecification && number === 1 ? { canvas: { ...input.canvas, markdown,
        revision: input.canvas.revision + 1, annotations: [] } } : {}),
      message: `Reference reply ${number}`, referenceState } });
  });
}

test("a completed reply stores source pointers for the final specification and relays them after reload", async ({ page }) => {
  const received = [], errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await mockReplies(page, received, { updateSpecification: true });
  await open(page);
  await send(page, "Review the UART requirements.", 1);
  const stored = await page.evaluate(() => ({ instruction: window.UartDebugAvrAiWorkspace.getInstruction(),
    conversation: window.UartDebugAvrAiWorkspace.getConversation() }));
  const finalHash = specificationHash(stored.instruction.markdown);
  expect(stored.instruction.markdown).toContain("Approved UART settings.");
  expect(stored.conversation.messages[1].referenceState.specificationHash).toBe(finalHash);
  expect(received[0].referenceHistory).toEqual([]);
  await page.reload({ waitUntil: "load" });
  await send(page, "Confirm those settings.", 2);
  expect(received[1].referenceHistory).toEqual([stored.conversation.messages[1].referenceState]);
  expect(received[1].referenceHistory[0].specificationHash).toBe(specificationHash(received[1].canvas.markdown));
  expect(received[1].history.map(item => Object.keys(item).sort())).toEqual([["content", "role"], ["content", "role"]]);
  expect(errors).toEqual([]);
});

test("retry and a later message use only source pointers from their selected ancestry", async ({ page }) => {
  const received = [];
  await mockReplies(page, received);
  await open(page);
  await send(page, "First question.", 1);
  await send(page, "Second question.", 2);
  expect(received[1].referenceHistory[0].sources[0].documentId).toBe("Hardware/reference-1.md");
  await page.locator('.project-chat-message[data-role="assistant"]').last()
    .getByRole("button", { name: "Retry response", exact: true }).click();
  await expect(page.locator('.project-chat-message[data-role="assistant"]').last()).toContainText("Reference reply 3");
  await expect(page.locator("#projectChatSendBtn")).toHaveAttribute("aria-label", "Send message");
  expect(received[2].referenceHistory.map(item => item.sources[0].documentId)).toEqual(["Hardware/reference-1.md"]);
  await send(page, "Follow the selected answer.", 4);
  expect(received[3].referenceHistory.map(item => item.sources[0].documentId))
    .toEqual(["Hardware/reference-1.md", "Hardware/reference-3.md"]);
  const count = await page.evaluate(() => window.UartDebugAvrAiWorkspace.getChats().threads[0].messages.length);
  expect(count).toBe(7);
  await page.locator("#projectChatNewBtn").click();
  await send(page, "Separate conversation.", 5);
  expect(received[4].referenceHistory).toEqual([]);
});
