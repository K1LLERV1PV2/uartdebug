"use strict";
const { test, expect } = require("playwright/test");

test.beforeEach(async ({ page }) => {
  page.__errors = [];
  page.on("pageerror", error => page.__errors.push(error.message));
});
test.afterEach(async ({ page }) => { expect(page.__errors).toEqual([]); });

async function open(page) {
  await page.goto("/avr", { waitUntil: "load" });
  await page.waitForFunction(() => window.UartDebugAvrAiWorkspace && window.UartDebugAnnotations);
  await page.evaluate(async () => {
    const { project } = await (await fetch("/api/avr/ai/projects/motion-example")).json();
    await window.UartDebugAvrMiniProjects.install(project);
  });
}
async function nativeSelect(locator) {
  await locator.evaluate(element => {
    (element.closest('[role="document"], [tabindex="0"]') || element).focus({ preventScroll: true });
    const range = document.createRange(); range.selectNodeContents(element);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
}
async function codeSelect(page, selector, from, to) {
  await page.locator(selector).evaluate((element, { from, to }) => {
    const cm = element.CodeMirror; cm.focus(); cm.setSelection(from, to);
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  }, { from, to });
}
async function dragSelect(page, locator) {
  await locator.hover();
  const box = await locator.evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    return range.getBoundingClientRect().toJSON();
  });
  await page.mouse.move(box.x + 0.5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.right - 0.5, box.y + box.height / 2, { steps: 12 });
  await page.mouse.up();
}
async function add(page) { await page.getByRole("button", { name: "Add to chat", exact: true }).click(); }
const cards = page => page.locator(".ui-annotations > .ui-annotation");

test("specification selection becomes a persistent quoted draft and sends a readable snapshot with its comment", async ({ page }, info) => {
  const received = [];
  await page.route("**/api/avr/ai/chat", async route => {
    const input = route.request().postDataJSON(); received.push(input);
    await route.fulfill({ json: { ok: true, kind: "chat", stage: "chat", baseRevision: input.canvas.revision, message: "This is the selected hardware requirement." } });
  });
  await open(page);
  await page.locator("#projectChatInput").fill("Keep my request.");
  const fragment = page.locator("#projectInstructionDropZone .CodeMirror-line").filter({ hasText: "ATtiny1624" }).first();
  await dragSelect(page, fragment);
  await expect(page.getByRole("button", { name: "Add to chat", exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("annotation-selection.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Add to chat", exact: true })).toBeHidden();
  expect(await page.evaluate(() => getSelection().toString())).toContain("ATtiny1624");
  await page.keyboard.press("Control+Shift+Enter");
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first().locator("blockquote")).toContainText("ATtiny1624");
  await expect(page.locator("#projectChatInput")).toHaveValue("Keep my request.");
  await page.getByRole("textbox", { name: "Comment on annotation 1", exact: true }).fill("Explain this choice.");
  await page.locator("#projectChatInput").focus();
  await page.reload({ waitUntil: "load" });
  await expect(cards(page)).toHaveCount(1);
  await expect(page.getByRole("textbox", { name: "Comment on annotation 1", exact: true })).toHaveValue("Explain this choice.");
  await expect(page.locator("#projectChatInput")).toHaveValue("Keep my request.");
  const before = await page.evaluate(() => window.UartDebugAvrAiWorkspace.getInstruction().markdown);
  await page.locator("#projectInstructionDropZone .CodeMirror-scroll").evaluate(element => { element.scrollTop = element.scrollHeight; });
  await cards(page).first().locator(".ui-annotation-source").click();
  await expect.poll(() => fragment.evaluate(element => {
    const text = element.getBoundingClientRect(), frame = element.closest(".CodeMirror-scroll").getBoundingClientRect();
    return text.top >= frame.top && text.bottom <= frame.bottom;
  })).toBe(true);
  await page.keyboard.type("must not edit the specification");
  expect(await page.evaluate(() => window.UartDebugAvrAiWorkspace.getInstruction().markdown)).toBe(before);
  await page.locator("#projectChatSendBtn").click();
  await expect.poll(() => received.length).toBe(1);
  expect(received[0].message).toContain("> **Source: Specification · Motion example**");
  expect(received[0].message).toContain("Explain this choice.");
  expect(received[0].message).toContain("Keep my request.");
  expect(received[0].message).not.toContain("uartdebug-draft");
  await expect(page.locator('.project-chat-message[data-role="user"] blockquote')).toHaveCount(1);
  await expect(cards(page)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("annotation-sent.png") });
});

test("code and Description share annotation cards, support keyboard add and keep ownership when changing chats", async ({ page }, info) => {
  await open(page);
  await codeSelect(page, "#editorHost .CodeMirror", { line: 0, ch: 0 }, { line: 0, ch: 15 });
  await add(page);
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first().locator(".ui-annotation-source")).toContainText("lines 1–1");
  expect(await page.locator("#editorHost .CodeMirror").evaluate(element => element.CodeMirror.somethingSelected())).toBe(true);
  await codeSelect(page, "#projectDocumentationPane .CodeMirror", { line: 0, ch: 0 }, { line: 0, ch: 16 });
  await page.keyboard.press("Control+Shift+Enter");
  await expect(cards(page)).toHaveCount(2);
  await expect(cards(page).nth(1).locator("blockquote")).toHaveText("# Motion example");
  await page.locator("#projectChatInput").fill("Compare these two fragments.");
  await page.locator("#projectChatNewBtn").click();
  await expect(cards(page)).toHaveCount(0);
  await page.locator("#projectChatHistoryBtn").click();
  await expect(page.locator("#projectChatHistoryList")).not.toContainText("uartdebug-draft");
  await expect(page.locator("#projectChatHistoryList")).not.toContainText('"annotations"');
  const previous = page.locator("[data-chat-open]").filter({ hasText: "Compare these two fragments." });
  await previous.click();
  await expect(cards(page)).toHaveCount(2);
  await page.setViewportSize({ width: 1024, height: 884 });
  await page.screenshot({ path: info.outputPath("annotation-composer-1024.png") });
  await page.getByRole("button", { name: "Remove annotation 1", exact: true }).click();
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first().locator(".ui-annotation-source")).toContainText("Description");
  await expect(page.locator("#projectChatInput")).toHaveValue("Compare these two fragments.");
});

test("notification text can be quoted from its modal without leaving a blocking dialog over the composer", async ({ page }, info) => {
  await open(page);
  await page.evaluate(() => window.UartDebugNotifications.notify({ title: "Compilation", message: "Build completed successfully.", details: "Compiler finished. HEX is ready.", tone: "success" }));
  await page.locator("#notificationsBtn").click();
  const fragment = page.locator(".notification-detail-summary");
  await expect(fragment).toBeVisible();
  await nativeSelect(fragment);
  await page.screenshot({ path: info.outputPath("annotation-notification-selection.png") });
  await add(page);
  await expect(page.locator("#notificationModal")).toBeHidden();
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first().locator("blockquote")).toHaveText("Build completed successfully.");
  await expect(page.locator("#projectChatInput")).toBeFocused();
});

test("UART opens an annotation in a new AVR tab while preserving the original terminal and existing draft", async ({ page, context }, info) => {
  let requests = 0;
  await context.route("**/api/avr/ai/chat", route => { requests++; return route.abort(); });
  await open(page);
  await page.locator("#projectChatInput").fill("Keep this existing draft.");
  await expect.poll(() => page.evaluate(() => window.UartDebugAvrAiWorkspace.getConversation().draft)).toBe("Keep this existing draft.");
  await page.goto("/uart", { waitUntil: "load" });
  await page.locator("#terminalReceived").evaluate(element => { element.textContent = "[12:34:56] Sensor ready: 24.5 C"; });
  await nativeSelect(page.locator("#terminalReceived"));
  const nextPage = context.waitForEvent("page");
  await add(page);
  const chat = await nextPage;
  await chat.waitForURL("**/avr**");
  await expect(chat.locator(".ui-annotations > .ui-annotation")).toHaveCount(1);
  await expect(chat.locator(".ui-annotation-quote")).toContainText("Sensor ready: 24.5 C");
  await expect(chat.locator("#projectChatInput")).toHaveValue("Keep this existing draft.");
  expect(await chat.evaluate(() => window.opener)).toBeNull();
  expect(page.url()).toContain("/uart");
  await expect(page.locator("#terminalReceived")).toHaveText("[12:34:56] Sensor ready: 24.5 C");
  expect(requests).toBe(0);
  await chat.screenshot({ path: info.outputPath("annotation-uart-transfer.png") });
});

test("oversized annotations preserve the draft and composer selection cannot annotate itself", async ({ page }) => {
  await open(page);
  await page.locator("#projectChatInput").fill("Do not replace this draft.");
  await page.locator("#editorHost .CodeMirror").evaluate(element => {
    const cm = element.CodeMirror; cm.focus(); cm.setSelection({ line: 0, ch: 0 }, { line: 79, ch: 0 });
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
  await add(page);
  await expect(cards(page)).toHaveCount(0);
  await expect(page.locator("#projectChatInput")).toHaveValue("Do not replace this draft.");
  await expect(page.locator(".notification-toast").filter({ hasText: "shorter fragment" }).first()).toBeVisible();
  await page.locator("#projectChatInput").focus();
  await page.keyboard.press("Control+A");
  await expect(page.getByRole("button", { name: "Add to chat", exact: true })).toBeHidden();
});

test("a response fragment can be discussed without sending until the user submits", async ({ page }, info) => {
  const received = [];
  await page.route("**/api/avr/ai/chat", async route => {
    const input = route.request().postDataJSON(); received.push(input);
    await route.fulfill({ json: { ok: true, kind: "chat", stage: "chat", baseRevision: input.canvas.revision,
      message: "Use the current project files when configuring the timer." } });
  });
  await open(page);
  await page.locator("#projectChatInput").fill("Explain the timer.");
  await page.locator("#projectChatSendBtn").click();
  const response = page.locator('.project-chat-message[data-role="assistant"] .project-chat-message-content p');
  await expect(response).toHaveText("Use the current project files when configuring the timer.");
  await nativeSelect(response);
  await add(page);
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first().locator(".ui-annotation-source")).toContainText("AI response");
  expect(received).toHaveLength(1);
  await page.getByRole("textbox", { name: "Comment on annotation 1", exact: true }).fill("Which files specifically?");
  await page.locator("#projectChatSendBtn").click();
  await expect.poll(() => received.length).toBe(2);
  expect(received[1].message).toContain("Which files specifically?");
  expect(received[1].message).toContain("> Use the current project files");
  await page.screenshot({ path: info.outputPath("annotation-response-followup.png") });
});

test("sent code and Markdown snapshots retain literal newlines, indentation, markup and embedded fences", async ({ page }, info) => {
  const received = [];
  await page.route("**/api/avr/ai/chat", async route => {
    const input = route.request().postDataJSON(); received.push(input);
    await route.fulfill({ json: { ok: true, kind: "chat", stage: "chat", baseRevision: input.canvas.revision, message: "The quoted sources have been kept." } });
  });
  await open(page);
  const code = "int main(void) {\n  *ptr = 1;\n  return 0;\n}";
  const markdown = "# Heading\n**literal**\n<svg><text>literal</text></svg>\n```md\n  a > b\n```";
  for (const [selector, text] of [["#editorHost .CodeMirror", code], ["#projectDocumentationPane .CodeMirror", markdown]]) {
    await page.locator(selector).evaluate((element, text) => {
      const cm = element.CodeMirror; cm.setValue(text); cm.focus();
      cm.setSelection({ line: 0, ch: 0 }, cm.posFromIndex(text.length));
      element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    }, text);
    await add(page);
  }
  await expect(cards(page)).toHaveCount(2);
  await page.locator("#projectChatInput").fill("Keep these sources literal.");
  await page.locator("#projectChatSendBtn").click();
  const content = page.locator('.project-chat-message[data-role="user"] .project-chat-message-content');
  const snapshots = content.locator(".ui-annotation-snapshot");
  await expect(snapshots).toHaveCount(2);
  expect(await snapshots.nth(0).textContent()).toBe(code);
  expect(await snapshots.nth(1).textContent()).toBe(markdown);
  await expect(snapshots.nth(0).locator("code")).toHaveCSS("white-space", "pre-wrap");
  await expect(snapshots.nth(1).locator("code")).toHaveCSS("font-family", await content.evaluate(element => getComputedStyle(element).fontFamily));
  await expect(content.locator("h1, svg, .project-chat-code-header")).toHaveCount(0);
  expect(received).toHaveLength(1);
  expect(received[0].message).toContain(">   *ptr = 1;\n>   return 0;");
  expect(received[0].message).toContain("> ````text\n> # Heading");
  await page.screenshot({ path: info.outputPath("annotation-literal-after.png") });
});

test("Go to source uses the captured line when the same code fragment occurs twice", async ({ page }) => {
  await open(page);
  await page.locator("#editorHost .CodeMirror").evaluate(element => {
    const cm = element.CodeMirror;
    cm.setValue(Array.from({ length: 90 }, (_, index) => [5, 70].includes(index) ? "return 0;" : `// Source line ${index + 1}`).join("\n"));
    cm.focus(); cm.setSelection({ line: 70, ch: 0 }, { line: 70, ch: 9 });
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
  await add(page);
  await expect(cards(page).first().locator(".ui-annotation-source")).toContainText("lines 71–71");
  await page.locator("#editorHost .CodeMirror").evaluate(element => {
    element.CodeMirror.setCursor({ line: 0, ch: 0 }); element.CodeMirror.scrollTo(null, 0);
  });
  await page.locator("#projectChatInput").focus();
  await cards(page).first().locator(".ui-annotation-source").click();
  await expect.poll(() => page.locator("#editorHost .CodeMirror").evaluate(element => element.CodeMirror.getCursor().line)).toBe(70);
  await expect.poll(() => page.locator("#editorHost .CodeMirror").evaluate(element => {
    const cm = element.CodeMirror, line = cm.charCoords({ line: 70, ch: 0 }, "window");
    const frame = cm.getScrollerElement().getBoundingClientRect();
    return line.top >= frame.top && line.bottom <= frame.bottom;
  })).toBe(true);
});
