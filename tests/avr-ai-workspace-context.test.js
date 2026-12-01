"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createAvrAiService, normalizeChatRequest } = require("../backend/avr-ai-service");

function request() {
  return { message: "What can you do?", requestSource: "message", history: [], dialogueVersion: 2,
    mcu: "attiny1624", packageName: "SOIC-14",
    canvas: { schemaVersion: 2, revision: 7, locale: "en", annotations: [],
      markdown: "# Specification marker\n".repeat(1000), modelYaml: "model_marker: actual\n".repeat(1000),
      target: { mcu: "attiny1624", packageName: "SOIC-14" } },
    currentProject: { instanceId: "working-project", contract: "uartdebug-project/v3", title: "Working project",
      sourceName: "working.c", guideName: "working Description.md", guideLocale: "en",
      source: "// Source marker\r\n".repeat(2000), guide: "Description marker\n".repeat(3000),
      specification: { name: "working.yaml", content: "resource_marker: actual\n".repeat(1000) } },
    workspace: { controls: ["open_projects", "open_description", "write_description"], openPanels: ["chat"],
      currentFile: "working.c", guideFile: "working Description.md", port: "Disconnected",
      projects: [{ id: "working-project", title: "Working project" }], notifications: ["Notification marker"],
      chips: ["ATtiny1624"], packages: ["SOIC-14"],
      looseCode: "// Loose source marker\n".repeat(1000), looseDescription: "Loose Description marker\n".repeat(1000),
      descriptionHint: "Empty Description placeholder marker" } };
}

const reply = message => ({ action: "reply", message, canvas: null, project: null });
const envelope = output => ({ id: "test-response", status: "completed", model: "gpt-6.1-sol", output,
  usage: { input_tokens: 120, output_tokens: 30, total_tokens: 150 } });
const final = message => envelope([{ type: "message", role: "assistant", phase: "final_answer",
  content: [{ type: "output_text", text: JSON.stringify(reply(message)) }] }]);
const call = (name, args, id) => envelope([{ type: "function_call", name, call_id: id,
  arguments: JSON.stringify(args) }]);

function service(provider) {
  return createAvrAiService({ environment: { AI_ENABLED: "1", OPENAI_API_KEY: "test-only",
    AI_COMPILE_VERIFY_ENABLED: "0", AI_COMPILE_MAX_REPAIR_ATTEMPTS: "0" },
    loadKnowledge: () => ({ id: "UartDebug3", version: "a".repeat(40), repository: "Sergey-Bulanov/UartDebug3",
      manifest: { files: {} }, initialRules: ["AGENTS.md", "Rules/01.md", "Rules/02.md", "Rules/03.md", "Rules/04.md"]
        .map(path => ({ path, text: "Full pinned project rules." })), initialKnowledge: [], documents: [],
      devices: [{ mcu: "ATtiny1624", packages: ["SOIC-14"], pinouts: { "SOIC-14": { pins: {} } } }],
      corpus: { documents: [] }, reviewedFacts: { facts: [] }, dfpRegisters: { devices: [] } }),
    resolveKnowledge: ({ mcu, packageName }) => ({ supported: true, context: "Local knowledge metadata.",
      manifest: { id: "UartDebug3", version: "a".repeat(40), mcu, packageName } }),
    fetch: async (_url, init) => ({ ok: true, status: 200, json: async () => provider(JSON.parse(init.body)) }) });
}

const outputs = body => body.input.filter(item => item.type === "function_call_output").map(item => ({
  callId: item.call_id, ...JSON.parse(item.output) }));

test("large workspace capability questions send metadata, with actual files available only on demand", async () => {
  const raw = request(), bodies = [];
  const result = await service(body => { bodies.push(body); return final("I can help with this site."); }).processChat(raw);
  assert.equal(result.message, "I can help with this site.");
  assert.equal(bodies.length, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(bodies[0])) < 6000);
  const payload = JSON.parse(bodies[0].input.at(-1).content);
  assert.equal(payload.message, raw.message);
  assert.equal(payload.currentProject.title, raw.currentProject.title);
  assert.equal(payload.workspace.projectCount, 1);
  assert.equal(payload.workspace.hasDescription, true);
  for (const marker of ["Specification marker", "model_marker", "Source marker", "Description marker", "resource_marker",
    "Loose source marker", "Notification marker", "placeholder marker"]) assert.ok(!JSON.stringify(bodies[0]).includes(marker), marker);
  assert.ok(!bodies[0].instructions.includes("Full pinned project rules."));
  assert.deepEqual(bodies[0].tools.find(tool => tool.name === "read_workspace_context").parameters.properties.view.enum,
    ["project", "code", "description", "specification"]);
});

test("Description read and rule handoffs retain authoritative contents once, without synthetic user messages", async () => {
  const raw = request(), normalized = normalizeChatRequest(raw), bodies = [];
  const steps = [body => call("read_workspace_context", { view: "description" }, "description-read"),
    body => call("use_project_rules", {}, "initial-rules"),
    body => call("read_avr_documentation", { requests: [{ operation: "catalog" }] }, "catalog-read"),
    body => call("use_project_rules", {}, "research-rules"), body => final("The Description has been reviewed.")];
  raw.message = "Read my current Description, then check its technical information.";
  const result = await service(body => { bodies.push(body); return steps.shift()(body); }).processChat(raw);
  assert.equal(result.message, "The Description has been reviewed.");
  const description = outputs(bodies[1]).find(item => item.callId === "description-read");
  assert.equal(description.content, normalized.currentProject.guide);
  assert.equal(description.placeholder, "");
  assert.ok(!JSON.stringify(description).includes("Source marker"));
  assert.ok(!JSON.stringify(description).includes("model_marker"));
  const handoff = outputs(bodies[2]).find(item => item.projectContext).projectContext;
  assert.equal(handoff.currentProject.source, normalized.currentProject.source);
  assert.equal(handoff.currentProject.guide, undefined);
  assert.equal(handoff.currentProject.specification.content, normalized.currentProject.specification.content);
  assert.deepEqual(handoff.canvas, normalized.canvas);
  assert.deepEqual(handoff.contentReferences, [{ path: "/currentProject/guide", callId: "description-read", outputPath: "/content" }]);
  assert.equal(outputs(bodies.at(-1)).filter(item => item.projectContext).length, 1);
  assert.equal(outputs(bodies[2]).filter(item => item.content === normalized.currentProject.guide ||
    item.projectContext?.currentProject?.guide === normalized.currentProject.guide).length, 1);
  for (let i = 1; i < bodies.length; i++) assert.deepEqual(bodies[i].input.slice(0, bodies[i - 1].input.length), bodies[i - 1].input);
  for (const body of bodies) {
    assert.equal(body.input.filter(item => item.role === "user").length, 1);
    assert.equal(JSON.parse(body.input.find(item => item.role === "user").content).message, raw.message);
  }
});

test("repeated readonly view attempts stop after four without duplicating file contents", async () => {
  const bodies = [];
  const result = await service(body => {
    bodies.push(body);
    return body.tool_choice.tools?.some(tool => tool.name === "read_workspace_context")
      ? call("read_workspace_context", { view: "description" }, "repeat-" + bodies.length) : final("Here is your Description.");
  }).processChat(request());
  assert.equal(result.message, "Here is your Description.");
  assert.equal(bodies.length, 5);
  const reads = outputs(bodies.at(-1));
  assert.equal(reads.length, 4);
  assert.equal(reads.filter(item => item.content).length, 1);
  assert.equal(reads.filter(item => item.alreadyRead).length, 3);
  assert.ok(!bodies.at(-1).tool_choice.tools.some(tool => tool.name === "read_workspace_context"));
  for (const body of bodies) assert.deepEqual(body.tools, bodies[0].tools);
});

test("already-read source and specification stay in their original tool outputs across project handoff", async () => {
  const raw = request(), normalized = normalizeChatRequest(raw), bodies = [];
  const steps = [() => call("read_workspace_context", { view: "code" }, "code-read"),
    () => call("read_workspace_context", { view: "specification" }, "task-read"),
    () => call("use_project_rules", {}, "rules-read"), () => final("The project files are available.")];
  await service(body => { bodies.push(body); return steps.shift()(); }).processChat(raw);
  const all = outputs(bodies.at(-1)), source = all.find(item => item.callId === "code-read"),
    specification = all.find(item => item.callId === "task-read"), context = all.find(item => item.projectContext).projectContext;
  assert.equal(source.content, normalized.currentProject.source);
  assert.ok(source.content.includes("\r\n"));
  assert.deepEqual(specification.canvas, normalized.canvas);
  assert.deepEqual(specification.resources, normalized.currentProject.specification);
  assert.equal(context.currentProject.source, undefined);
  assert.equal(context.currentProject.specification, undefined);
  assert.equal(context.canvas, undefined);
  assert.equal(context.currentProject.guide, normalized.currentProject.guide);
  assert.deepEqual(context.contentReferences, [
    { path: "/currentProject/source", callId: "code-read", outputPath: "/content" },
    { path: "/canvas", callId: "task-read", outputPath: "/canvas" },
    { path: "/currentProject/specification", callId: "task-read", outputPath: "/resources" },
  ]);
  assert.equal(raw.currentProject.source, normalized.currentProject.source);
  assert.notEqual(raw.canvas.modelYaml, undefined);
});

test("readonly views distinguish empty active files, unassigned content and onboarding placeholders", async () => {
  for (const mode of ["project", "empty", "loose"]) {
    const raw = request(), bodies = [];
    raw.message = "Quote the current Description.";
    raw.currentProject.guide = mode === "empty" ? "" : "# Описание\r\nДействительный текст.";
    raw.workspace.looseDescription = "# Отдельное описание\r\nТекущий текст.";
    if (mode === "loose") raw.currentProject = null;
    const normalized = normalizeChatRequest(raw);
    await service(body => { bodies.push(body); return bodies.length === 1
      ? call("read_workspace_context", { view: "description" }, "actual-description") : final("Description read."); }).processChat(raw);
    const read = outputs(bodies[1])[0];
    assert.equal(read.content, normalized.currentProject ? normalized.currentProject.guide : normalized.workspace.looseDescription);
    assert.equal(read.placeholder, mode === "empty" ? normalized.workspace.descriptionHint : "");
    assert.equal(read.fileName, normalized.currentProject?.guideName || normalized.workspace.guideFile);
    assert.ok(!JSON.stringify(read).includes("Source marker"));
  }
});

test("project view exposes lists and available settings without file contents", async () => {
  const raw = request(), bodies = [];
  await service(body => { bodies.push(body); return bodies.length === 1
    ? call("read_workspace_context", { view: "project" }, "project-metadata") : final("Projects listed."); }).processChat(raw);
  const read = outputs(bodies[1])[0];
  assert.deepEqual(read.workspace.projects, raw.workspace.projects);
  assert.deepEqual(read.workspace.notifications, raw.workspace.notifications);
  assert.deepEqual(read.workspace.chips, raw.workspace.chips);
  for (const marker of ["Specification marker", "model_marker", "Source marker", "Description marker", "resource_marker",
    "Loose source marker", "placeholder marker"]) assert.ok(!JSON.stringify(read).includes(marker), marker);
});

test("readonly content requests reject unknown views, mutation fields and reads outside workspace", async () => {
  for (const args of [{ view: "delete" }, { view: "description", content: "overwrite" }, null]) {
    await assert.rejects(service(() => call("read_workspace_context", args, "invalid-view")).processChat(request()),
      error => error.code === "invalid_workspace_context_request");
  }
  const raw = request();
  raw.message = "AI-2: Review this project.";
  await assert.rejects(service(() => call("read_workspace_context", { view: "description" }, "wrong-phase")).processChat(raw),
    error => error.code === "invalid_workspace_context_request");
});
