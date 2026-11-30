"use strict";
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");
const {
  CANVAS_OUTPUT_SCHEMA,
  CanvasContractError,
  normalizeCanvas,
  validateCanvasOutput,
  parseProjectResources,
  codeRegions,
  validateSource,
  projectIdentity,
} = require("../backend/avr-canvas-contract");
function canvas(overrides = {}) {
  return {
    schemaVersion: 2,
    revision: 8,
    markdown:
      "# Project blink\n\nProject version - Ver.1.0\n\n## Hardware requirements\nATtiny1624, SOIC-14, PA3 LED.\n\n## Software requirements\nSet PA3 high.",
    locale: "en",
    annotations: [],
    target: { mcu: "attiny1624", packageName: "SOIC-14" },
    ...overrides,
  };
}
function annotation(overrides = {}) {
  return {
    id: "question-1",
    kind: "question",
    anchor: { quote: "PA3 LED", line: 5 },
    message: "Which pin?",
    status: "open",
    answer: "",
    ...overrides,
  };
}
function source(user = "") {
  return `// Project name: blink\n// Project version: Ver.1.0\n#include <xc.h>\n//+ Begin AI includes\n//- End AI includes\n//+ Begin AI globals\n//- End AI globals\n//+ Begin user globals\n${user}\n//- End user globals\nint main(void) {\n//+ Begin AI initialization\nPORTA.DIRSET = PIN3_bm;\n//- End AI initialization\n//+ Begin user initialization\n//- End user initialization\nwhile (1) {\n//+ Begin AI cyclic\n//- End AI cyclic\n//+ Begin user cyclic\n//- End user cyclic\n}\nreturn 0;\n}\n`;
}
function yaml() {
  return 'microcontroller:\n  model: ATtiny1624\n  package: SOIC-14\nhardware_resources: {}\nsoftware_dependencies:\n  includes:\n    - "#include <xc.h>"\n';
}
function generation() {
  return {
    action: "generate",
    message: "Code ready.",
    canvas: { markdown: canvas().markdown, locale: "en", annotations: [] },
    project: {
      title: "blink",
      summary: "GPIO output",
      version: "Ver.1.0",
      source: { name: "blink.c", content: source() },
      guide: null,
      resources: { name: "blink.yaml", content: yaml() },
    },
  };
}
const options = (operation = "generate", overrides = {}) => ({
  operation,
  canvas: canvas(),
  mcu: "attiny1624",
  packageName: "SOIC-14",
  ...overrides,
});

function v3ModelFixture({ task, dialogue } = {}) {
  const raw = generation();
  const markdown = task ?? [
    "# blink", "Microcontroller: ATtiny1624; Package: SOIC-14", "",
    "## Indicator", "### LED", "Turn on the LED.", "",
    "```text", "AI-1 : Technical decision.", "Use PA3 as a GPIO output.", "```", "+: ", "",
  ].join("\n");
  raw.canvas.markdown = markdown;
  if (dialogue) Object.assign(raw.canvas, { dialogue: [], acknowledged: [] });
  raw.project.version = "";
  const main = "int main(void) { PORTA.OUTSET = PIN3_bm; PORTA.DIRSET = PIN3_bm; while (1) {} }";
  const isr = "ISR(RTC_CNT_vect) { RTC.INTFLAGS = RTC_OVF_bm; }";
  raw.project.source.content = ["#include <xc.h>", "#include <avr/interrupt.h>", main, isr, ""].join("\n");
  const digest = value => createHash("sha256").update(value).digest("hex");
  const observed = (symbol, source) => ({
    state: "added", candidates: [{ selector: { symbol, match: `${symbol} definition` }, source, sha256: digest(source) }],
  });
  const status = { status: "not_checked", scope: null, sha256: null };
  const origin = { kind: "task", ref: "task:led", contribution: "Indicator behavior" };
  const element = (kind, data) => ({ id: `element_${kind}`, kind, purpose: `Use ${kind}`, origins: [{ ...origin }], data });
  const model = {
    consistency_checks: { task_matches_model: status, code_matches_model: status },
    project: { name: "blink", microcontroller: "ATtiny1624", package: "SOIC-14" },
    blocks: [{ id: "indicator", title: "Indicator", fragments: [{
      id: "led", title: "LED", solution: { status: "approved", shared_refs: ["element_variable"], elements: [
        element("resource", { peripheral: "PORT", instance: "PORTA", port_pin: "PA3", package_pin: 13 }),
        element("parameter", { name: "active_level", value: { literal: 1 } }),
        element("register", { resource_ref: "element_resource", name: "OUTSET", operation: "set", semantics: "Set output bit" }),
        element("algorithm", { phase: "initialization", steps: [{ action: "Set PA3 high" }], result: "LED lit" }),
        element("constant", { name: "mask", c_type: "unsigned char", value: { literal: 8 }, qualifiers: ["const"] }),
        element("define", { name: "LED_PIN", value: { expression: "PIN3_bm" } }),
        element("include", { header: "<xc.h>" }),
        element("build_option", { name: "optimization", value: { literal: "O2" }, tool: "XC8" }),
        element("setting", { name: "output_state", value: { literal: 1 }, application: "Initialize the LED" }),
        { ...element("function", { name: "main", return_type: "int", parameters: [], algorithm_refs: ["element_algorithm"] }), code_refs: ["code_main"] },
        { ...element("isr", { name: "rtc_interrupt", vector: "RTC_CNT_vect", algorithm_refs: ["element_algorithm"] }), code_refs: ["code_rtc"] },
      ] },
    }] }],
    shared: [{ ...element("variable", { name: "led_state", c_type: "unsigned char", initial: { literal: 0 }, access: [] }),
      status: "approved", used_by: ["led"] }],
    code: { observed_sha256: digest(raw.project.source.content), objects: [
      { id: "code_main", kind: "function", observed: observed("main", main) },
      { id: "code_rtc", kind: "isr", observed: observed("RTC_CNT_vect", isr) },
    ] },
  };
  const validate = () => {
    raw.project.resources.content = JSON.stringify(model);
    return validateCanvasOutput(raw, options("generate", {
      projectV3: true, conversation: !!dialogue, structuredDialogue: !!dialogue,
      canvas: canvas({ markdown, dialogue }),
    }));
  };
  return { model, validate };
}

test("UartDebug3 accepts every documented model element kind and separate code-object records", () => {
  const { validate } = v3ModelFixture();
  assert.equal(validate().action, "generate");
});

test("compact models expand groups, typed origins and evidence while proposals stay separate from generation", () => {
  const markdown = "# blink\nMicrocontroller: ATtiny1624; Package: SOIC-14\n\n## 1 Indicator\n### 1.1 LED\nTurn on the LED.";
  const checks = { status: "not_checked", scope: null, sha256: null };
  const model = {
    consistency_checks: { task_matches_model: checks, code_matches_model: checks }, format: 2,
    project: { name: "blink", microcontroller: "ATtiny1624", package: "SOIC-14" },
    blocks: [{ id: "indicator", title: "Indicator", fragments: [{ id: "led", title: "LED",
      solution: { status: "proposed", elements: [{ group: "register", defaults: { references: ["ev_port"], resource_ref: "port_a" },
        items: [{ id: "drive", name: "PORTA.OUTSET", operation: "write", value: 8 }] }] } }] }],
    shared: [{ kind: "resource", id: "port_a", status: "approved", origins: "task:led", peripheral: "PORT", instance: "PORTA" }], sources: { port: { path: "Hardware_References/PORT.md" } },
    evidence: { ev_port: { source_ref: "port", locator: "Output latch" } },
    code: { objects: [], observed_sha256: null },
  };
  const opts = options("analyze", { projectV3: true, compactModel: true, structuredDialogue: true,
    conversation: true, dialogueVersion: 2, canvas: canvas({ markdown, dialogue: [] }) });
  const response = {
    action: "clarify", message: "Please select a GPIO.", project: null,
    canvas: { markdown, locale: "en", annotations: [], acknowledged: [], dialogue: [], generationScope: [], modelYaml: JSON.stringify(model) },
  };
  const accepted = validateCanvasOutput(response, opts);
  assert.equal(accepted.canvas.modelYaml, response.canvas.modelYaml);
  model.blocks[0].fragments[0].solution.status = "approved";
  response.canvas.modelYaml = JSON.stringify(model);
  assert.throws(() => validateCanvasOutput(response, opts), /agreed task decision/);
  const agreed = { id: "AI-1", kind: "decision", anchor: { title: "LED", level: 3, parents: ["Indicator"], number: "1.1" },
    message: "Use PA3.", options: [], choice: null, answer: "" };
  const raw = generation();
  raw.project.version = "";
  raw.project.source.content = "#include <xc.h>\nint main(void) { while (1) {} }\n";
  raw.canvas = { ...response.canvas, modelYaml: null };
  const generate = () => {
    raw.project.resources.content = JSON.stringify(model);
    return validateCanvasOutput(raw, { ...opts, operation: "generate", canvas: { ...opts.canvas, dialogue: [agreed], modelYaml: accepted.canvas.modelYaml } });
  };
  assert.equal(generate().action, "generate");
  model.blocks[0].fragments[0].solution.elements[0].defaults.references = ["no_such_evidence"];
  assert.throws(generate, /appropriate kind/);
  model.blocks[0].fragments[0].solution.elements[0].defaults.references = ["ev_port"];
  model.code.texts = { incorrect: "sample" };
  assert.throws(generate, /snapshot text checksums/);
  delete model.code.texts;
  delete model.format;
  assert.throws(generate, /preserve the existing model format/);
});

test("UartDebug3 reports precise bounded field paths for model and code errors", () => {
  const cases = [
    ["shared[0].kind", model => { model.shared[0].kind = "private rejected value"; }, "must be one of"],
    ["shared[0].purpose", model => { model.shared[0].purpose = ""; }, "must describe"],
    ["shared[0].data", model => { model.shared[0].data = []; }, "must be a mapping"],
    ["shared[0].origins", model => { model.shared[0].origins = []; }, "must be a nonempty list"],
    ["shared[0].origins[0].ref", model => { model.shared[0].origins[0].ref = "task:indicator"; },
      "must refer to an existing fragment identifier"],
    ["blocks[0].fragments[0].solution.elements[0].data.package_pin",
      model => { model.blocks[0].fragments[0].solution.elements[0].data.package_pin = "13"; }, "must be the exact package pin number"],
    ["shared[0].used_by[0]", model => { model.shared[0].used_by = ["code_main"]; }, "must refer to an existing fragment identifier"],
    ["code.objects[0].kind", model => { model.code.objects[0].kind = "parameter"; }, "must be one of"],
    ["code.objects[0]", model => { delete model.code.objects[0].observed; }, "must have a checked snapshot or an observed record"],
    ["blocks[0].title", model => { model.blocks[0].title = "Wrong"; }, "must follow the approved task headings"],
    ["project.package", model => { model.project.package = ["SOIC-14"]; }, "must match the selected package"],
  ];
  for (const [path, mutate, reason] of cases) {
    const { model, validate } = v3ModelFixture();
    mutate(model);
    assert.throws(validate, error => error.code === "invalid_generated_canvas" && error.modelPath === path &&
      error.message.startsWith(`Model ${path} ${reason}`) && !error.message.includes("private rejected value"));
  }
});

test("UartDebug3 resolves approved structured decisions against numbered task fragments", () => {
  const task = ["# blink", "Microcontroller: ATtiny1624; Package: SOIC-14", "", "## 1 Indicator",
    "### 1.1 LED", "Turn on the LED.", "#### 1.1.1 Output", "Use PA3.", "## Continue work", ""].join("\n");
  const decision = { id: "AI-1", kind: "decision", anchor: { title: "LED", number: "1.1", level: 3 },
    message: "Use PA3 as a GPIO output.", options: [], choice: null, answer: "" };
  const question = { ...decision, id: "AI-2", kind: "question", message: "Confirm PA3?", options: ["Yes", "No"] };
  const accepted = v3ModelFixture({ task, dialogue: [decision, { ...question, choice: 0 }] });
  assert.equal(accepted.validate().canvas.markdown, task);
  const suffix = task.replace("## 1 Indicator", "## Indicator 1").replace("### 1.1 LED", "### LED 1.1")
    .replace("#### 1.1.1 Output", "#### Output 1.1.1");
  assert.equal(v3ModelFixture({ task: suffix, dialogue: [decision] }).validate().action, "generate");
  accepted.model.blocks[0].title = "Indicator 1";
  assert.throws(accepted.validate, /follow the approved task headings/);
  assert.throws(v3ModelFixture({ task, dialogue: [decision, question] }).validate, /Resolve and record the technical decisions/);
  assert.equal(v3ModelFixture({ task, dialogue: [decision, { ...question, submitted: true }] }).validate().action, "generate");
  const orphanQuestion = { ...question, anchor: { ...question.anchor, title: "Removed fragment" } };
  assert.equal(v3ModelFixture({ task, dialogue: [decision, orphanQuestion] }).validate().action, "generate");
  const obsolete = { ...decision, anchor: { ...decision.anchor, title: "Other indicator" } };
  assert.throws(v3ModelFixture({ task, dialogue: [obsolete] }).validate, /Resolve and record the technical decisions/);
});

test("UartDebug3 historical task titles can end in an ordinary number", () => {
  const task = ["# blink", "Microcontroller: ATtiny1624; Package: SOIC-14", "## Indicator 2", "### LED", "Turn on the LED.",
    "```text", "AI-1 : Technical decision.", "Use PA3 as a GPIO output.", "```", "+: ", ""].join("\n");
  const { model, validate } = v3ModelFixture({ task });
  model.blocks[0].title = "Indicator 2";
  assert.equal(validate().action, "generate");
  model.blocks[0].title = "Indicator";
  assert.throws(validate, /follow the approved task headings/);
});

test("UartDebug3 can generate from imported decisions and historical unnumbered headings", () => {
  const task = ["# blink", "Microcontroller: ATtiny1624; Package: SOIC-14", "## Indicator", "### LED", "Turn on the LED.", ""].join("\n");
  const decision = { id: "AI-1", kind: "decision", anchor: { title: "LED", number: "", level: 3, parents: ["Indicator"] },
    message: "Use PA3 as a GPIO output.", options: [], choice: null, answer: "" };
  assert.equal(v3ModelFixture({ task, dialogue: [decision] }).validate().action, "generate");
  const mixed = task.replace("## Indicator", "## Indicator 1");
  assert.equal(v3ModelFixture({ task: mixed, dialogue: [decision] }).validate().action, "generate");
});

test("empty draft review requires inline remarks and accepts an explicitly authorized initial question", () => {
  const raw = {
    ...generation(),
    action: "clarify",
    project: null,
    canvas: { markdown: "", locale: "en", annotations: [] },
  };
  const opts = options("analyze", {
    canvas: canvas({ markdown: "" }),
    currentProject: null,
  });
  assert.throws(() => validateCanvasOutput(raw, opts), /initial questions/);
  raw.canvas.markdown = "> ###### *[AI.1] Question.*";
  assert.throws(() => validateCanvasOutput(raw, opts), /initial questions/);
  raw.canvas.markdown =
    "> ###### *[AI.1] Question.*\n>\n> What project name and version should be used?";
  assert.equal(validateCanvasOutput(raw, opts).canvas.markdown, raw.canvas.markdown);
});

test("review localizes all remark types for English and Russian regional locales", () => {
  for (const [locale, prefix, types, body] of [
    ["en", "AI", ["Question", "Information", "Error"], "Specify the project name."],
    ["en-US", "AI", ["Question", "Information", "Error"], "Specify the project name."],
    ["ru", "ИИ", ["Вопрос", "Информация", "Ошибка"], "Укажите имя проекта."],
    ["ru-RU", "ИИ", ["Вопрос", "Информация", "Ошибка"], "Укажите имя проекта."],
  ]) {
    const markdown = types
      .map((type, index) => `> ###### *[${prefix}.${index + 1}] ${type}.*\n>\n> ${body}`)
      .join("\n\n");
    const raw = {
      action: "clarify",
      message: body,
      canvas: { markdown, locale, annotations: [] },
      project: null,
    };
    const result = validateCanvasOutput(raw, options("analyze", {
      canvas: canvas({ markdown: "", locale }),
    }));
    assert.equal(result.canvas.markdown, markdown, locale);
    assert.equal(result.canvas.locale, locale);
  }
});

test("review rejects mixed-language type labels and incorrectly localized new IDs", () => {
  for (const [locale, heading] of [
    ["en", "[ИИ.1] Вопрос"],
    ["en-US", "[AI.1] Информация"],
    ["ru-RU", "[ИИ.1] Error"],
    ["en", "[ИИ.1] Question"],
    ["ru", "[AI.1] Вопрос"],
  ]) {
    const raw = {
      action: "clarify",
      message: "Review the question.",
      canvas: {
        markdown: `> ###### *${heading}.*\n>\n> Project details?`,
        locale,
        annotations: [],
      },
      project: null,
    };
    assert.throws(
      () => validateCanvasOutput(raw, options("analyze", {
        canvas: canvas({ markdown: "", locale }),
      })),
      (error) => error instanceof CanvasContractError &&
        error.code === "invalid_generated_canvas" && /canvas language/.test(error.message),
      `${locale}: ${heading}`,
    );
  }
});

test("an empty draft without an explicit locale defaults to English", () => {
  const raw = {
    action: "clarify",
    message: "Укажите имя проекта.",
    canvas: {
      markdown: "> ###### *[ИИ.1] Вопрос.*\n>\n> Укажите имя проекта.",
      locale: "ru",
      annotations: [],
    },
    project: null,
  };
  const opts = options("analyze", { canvas: canvas({ markdown: "", locale: "" }) });
  assert.throws(() => validateCanvasOutput(raw, opts), /must use English/);
  raw.canvas = {
    markdown: "> ###### *[AI.1] Question.*\n>\n> What is the project name?",
    locale: "en",
    annotations: [],
  };
  assert.equal(validateCanvasOutput(raw, opts).canvas.locale, "en");
});

test("review can localize a legacy heading while retaining its complete ID, references and user answer", () => {
  const answer = "> > **Пользователь:**\n> > Keep the label [ИИ.7], version Ver.2.0, and имя «Мой проект».";
  const original = `${canvas().markdown}\n\n> ###### *[ИИ.7] Вопрос.*\n>\n> What is the project name?\n${answer}\n\nSee [ИИ.7] above.`;
  const markdown = original.replace("[ИИ.7] Вопрос.*", "[ИИ.7] Question.*") +
    "\n\n> ###### *[AI.8] Information.*\n>\n> The original reply has been retained.";
  const raw = {
    action: "clarify",
    message: "Review complete.",
    canvas: { markdown, locale: "en", annotations: [] },
    project: null,
  };
  const result = validateCanvasOutput(raw, options("analyze", {
    canvas: canvas({ markdown: original }),
  }));
  assert.equal(result.canvas.markdown, markdown);
  assert.ok(result.canvas.markdown.includes(answer));
  assert.ok(result.canvas.markdown.includes("See [ИИ.7] above."));
  assert.match(result.canvas.markdown, /\[ИИ\.7\] Question/);
  assert.match(result.canvas.markdown, /\[AI\.8\] Information/);
});

test("review preserves legacy IDs and allocates new numbers after existing remarks across prefixes", () => {
  const original = `${canvas().markdown}\n\n> ###### *[ИИ.7] Вопрос.*\n>\n> What is the project name?`;
  const raw = {
    action: "clarify",
    message: "Review complete.",
    canvas: {
      markdown: original.replace("[ИИ.7] Вопрос", "[AI.7] Question"),
      locale: "en",
      annotations: [],
    },
    project: null,
  };
  assert.throws(
    () => validateCanvasOutput(raw, options("analyze", {
      canvas: canvas({ markdown: original }),
    })),
    (error) => error instanceof CanvasContractError && error.code === "invalid_generated_canvas",
  );

  const existing = `${canvas().markdown}\n\n> ###### *[AI.9] Information.*\n>\n> Keep the chosen hardware.\n\n> ###### *[ИИ.12] Вопрос.*\n>\n> What is the project name?`;
  const localized = existing.replace("[ИИ.12] Вопрос", "[ИИ.12] Question");
  const opts = options("analyze", { canvas: canvas({ markdown: existing }) });
  for (const number of [1, 10]) {
    raw.canvas.markdown = `${localized}\n\n> ###### *[AI.${number}] Question.*\n>\n> What is the project version?`;
    assert.throws(
      () => validateCanvasOutput(raw, opts),
      (error) => error instanceof CanvasContractError && error.code === "invalid_generated_canvas",
    );
  }
  raw.canvas.markdown = `${localized}\n\n> ###### *[AI.13] Question.*\n>\n> What is the project version?`;
  assert.equal(validateCanvasOutput(raw, opts).canvas.markdown, raw.canvas.markdown);
});

test("noncanonical user blockquotes are not treated as AI remarks", () => {
  const quote = "> ###### *[REQ.1] Voltage requirement.*\n>\n> Supply the circuit with 3.3 V.";
  const raw = {
    action: "clarify",
    message: "Review complete.",
    canvas: { markdown: quote, locale: "en", annotations: [] },
    project: null,
  };
  const opts = options("analyze", { canvas: canvas({ markdown: quote }) });
  assert.equal(validateCanvasOutput(raw, opts).canvas.markdown, quote);
  assert.throws(
    () => validateCanvasOutput(raw, options("analyze", { canvas: canvas({ markdown: "" }) })),
    /initial questions/,
  );
});

test("remark validation ignores fenced, indented and nested quoted examples", () => {
  const examples = [
    "```markdown\n> ###### *[ИИ.1] Вопрос.*\n>\n> Example only.\n```",
    "> ~~~markdown\n> ###### *[ИИ.1] Вопрос.*\n>\n> Example only.\n> ~~~",
    "    > ###### *[ИИ.1] Вопрос.*\n    >\n    > Example only.",
    ">     ###### *[ИИ.1] Вопрос.*\n>\n> Example only.",
    "> > ###### *[ИИ.1] Вопрос.*\n> >\n> > Example only.",
    "- ```markdown\n  > ###### *[ИИ.1] Вопрос.*\n  >\n  > Example only.\n  ````",
  ];
  const question = "> ###### *[AI.1] Question.*\n>\n> What is the project name?";
  for (const example of examples) {
    const raw = {
      action: "clarify",
      message: "Review the question.",
      canvas: { markdown: `${example}\n\n${question}`, locale: "en", annotations: [] },
      project: null,
    };
    const opts = options("analyze", { canvas: canvas({ markdown: "" }) });
    assert.equal(validateCanvasOutput(raw, opts).canvas.markdown, raw.canvas.markdown);
    raw.canvas.markdown = example;
    assert.throws(() => validateCanvasOutput(raw, opts), /initial questions/);
  }
});

test("review accepts localized labels beyond English and Russian", () => {
  const markdown = "> ###### *[AI.1] Pregunta.*\n>\n> ¿Cuál es el nombre del proyecto?";
  const raw = {
    action: "clarify",
    message: "Indique el nombre del proyecto.",
    canvas: { markdown, locale: "es-MX", annotations: [] },
    project: null,
  };
  const result = validateCanvasOutput(raw, options("analyze", {
    canvas: canvas({ markdown: "", locale: "es-MX" }),
  }));
  assert.equal(result.canvas.markdown, markdown);
  assert.equal(result.canvas.locale, "es-MX");
});

test("generation and description retain existing mixed-language remarks exactly", () => {
  const markdown = canvas().markdown +
    "\n\n> ###### *[ИИ.1] Вопрос.*\n>\n> What is the project name?";
  for (const operation of ["generate", "describe"]) {
    const raw = generation();
    raw.canvas.markdown = markdown;
    const opts = options(operation, { canvas: canvas({ markdown }) });
    if (operation === "describe") {
      raw.action = "describe";
      raw.project.source = null;
      raw.project.resources = null;
      raw.project.guide = {
        name: "blink (description).md",
        locale: "en",
        content: "# GPIO\nPA3 is configured as output.",
      };
      opts.currentProject = { source: source(), guide: "" };
    }
    assert.equal(validateCanvasOutput(raw, opts).canvas.markdown, markdown);
    raw.canvas.markdown = markdown.replace("Вопрос", "Question");
    assert.throws(() => validateCanvasOutput(raw, opts), /preserve the specification exactly/);
  }
});

test("legacy instructions migrate without obsolete skill references or data loss", () => {
  const migrated = normalizeCanvas({
    schemaVersion: 1,
    revision: 4,
    markdown: "# Project\r\n",
    skillRefs: [{ id: "unused", version: "1" }],
  });
  assert.deepEqual(migrated, {
    schemaVersion: 2,
    revision: 4,
    markdown: "# Project\n",
    locale: "",
    annotations: [],
  });
});

test("canvas normalization preserves target, answers and valid authorship", () => {
  const input = canvas({
    annotations: [annotation({ answer: "Раз в секунду" })],
    authorship: {
      schemaVersion: 1,
      lines: canvas()
        .markdown.split("\n")
        .map(() => "human"),
      updatedAt: 20,
    },
  });
  assert.deepEqual(normalizeCanvas(input), input);
  const withStaleAnchor = canvas({
    annotations: [
      annotation({ anchor: { quote: "Deleted by user", line: 100 } }),
    ],
  });
  assert.equal(normalizeCanvas(withStaleAnchor).annotations.length, 1);
});

test("invalid revisions, duplicate annotation IDs and unanswered resolutions are rejected", () => {
  for (const input of [
    canvas({ revision: -1 }),
    canvas({ revision: Number.MAX_SAFE_INTEGER }),
    canvas({ annotations: [annotation(), annotation()] }),
    canvas({ annotations: [annotation({ status: "resolved" })] }),
    canvas({ annotations: [annotation({ id: "../../escape" })] }),
    canvas({ annotations: [annotation({ id: 123 })] }),
    canvas({ markdown: "x\0" }),
    canvas({ locale: "../../en" }),
  ])
    assert.throws(
      () => normalizeCanvas(input),
      (error) => error instanceof CanvasContractError && error.status === 400,
    );
});

test("the response schema keeps complete strict objects without a fixed peripheral allowlist", () => {
  function visit(schema) {
    if (schema.type === "object") {
      assert.equal(schema.additionalProperties, false);
      assert.deepEqual(schema.required, Object.keys(schema.properties));
      Object.values(schema.properties).forEach(visit);
    }
    if (schema.items) visit(schema.items);
    if (schema.anyOf) schema.anyOf.forEach(visit);
  }
  visit(CANVAS_OUTPUT_SCHEMA);
  assert.equal(
    CANVAS_OUTPUT_SCHEMA.properties.canvas.properties.annotations.maxItems,
    0,
  );
});
test("empty analysis can ask canonical inline questions without artificial seed text", () => {
  const raw = {
    action: "clarify",
    message: "Specify a project.",
    canvas: {
      markdown:
        "> ###### *[AI.1] Question.*\n>\n> What project should be developed?",
      locale: "en",
      annotations: [],
    },
    project: null,
  };
  const result = validateCanvasOutput(
    raw,
    options("analyze", {
      canvas: canvas({
        markdown: "",
        locale: "",
        target: { mcu: "", packageName: "" },
      }),
    }),
  );
  assert.match(result.canvas.markdown, /\[AI\.1\]/);
  assert.equal(result.project, null);
  assert.deepEqual(result.canvas.annotations, []);
});
test("stage boundaries prohibit generation during analysis and specification edits during generation", () => {
  assert.throws(() => validateCanvasOutput(generation(), options("analyze")));
  const edited = generation();
  edited.canvas.markdown += "\nAI changed requirements.";
  assert.throws(() => validateCanvasOutput(edited, options()));
  const raw = { ...generation(), action: "clarify", project: null };
  raw.canvas.markdown += "\nChanged before asking.";
  assert.throws(() => validateCanvasOutput(raw, options()));
});
test("generation matches name/version from the specification and exact selected hardware", () => {
  assert.equal(
    validateCanvasOutput(generation(), options()).project.source.name,
    "blink.c",
  );
  assert.deepEqual(projectIdentity("# Проект LED\nВерсия проекта - Ver.2.3"), {
    title: "LED",
    version: "Ver.2.3",
  });
  assert.equal(projectIdentity("# Project LED\nProject version - 2.3"), null);
  for (const mutate of [
    (raw) => {
      raw.project.title = "other";
    },
    (raw) => {
      raw.project.version = "Ver.9.0";
    },
    (raw) => {
      raw.project.resources.content = yaml().replace(
        "ATtiny1624",
        "ATtiny1627",
      );
    },
    (raw) => {
      raw.project.source.name = "../blink.c";
    },
    (raw) => {
      raw.project.source.name = "CON.c";
    },
    (raw) => {
      raw.canvas.locale = "ru";
    },
  ]) {
    const raw = generation();
    mutate(raw);
    assert.throws(() => validateCanvasOutput(raw, options()));
  }
});
test("resource YAML uses canonical mappings and preserves complete dependencies and extra fields", () => {
  const content =
    yaml().replace(
      "hardware_resources: {}",
      "hardware_resources:\n  ADC0:\n    mode: single",
    ) + "application:\n  note: preserved\n";
  const resources = parseProjectResources(content, {
    mcu: "attiny1624",
    packageName: "SOIC-14",
  });
  assert.equal(resources.hardware_resources.ADC0.mode, "single");
  assert.equal(resources.application.note, "preserved");
  for (const content of [
    "microcontroller: {}\nhardware_resources: {}",
    yaml().replace('"#include <xc.h>"', '"xc.h"'),
    yaml().replace("hardware_resources: {}", "hardware_resources: []"),
    yaml() + "microcontroller: {}\n",
    yaml().replace(
      "hardware_resources: {}",
      "hardware_resources: &shared {}\ncopy: *shared",
    ),
    yaml().replace("hardware_resources: {}", "hardware_resources: !unsafe {}"),
  ])
    assert.throws(() => parseProjectResources(content));
});
test("user C regions are preserved exactly; damaged, nested and temporary markers are rejected", () => {
  const previous = source("int user_counter = 2;");
  const raw = generation();
  raw.project.source.content = previous.replace(
    "PORTA.DIRSET = PIN3_bm;",
    "PORTA.DIRSET = PIN4_bm;",
  );
  assert.doesNotThrow(() =>
    validateCanvasOutput(
      raw,
      options("generate", {
        currentProject: { sourceName: "blink.c", source: previous },
      }),
    ),
  );
  raw.project.source.content = raw.project.source.content.replace(
    "user_counter = 2",
    "user_counter = 3",
  );
  assert.throws(() =>
    validateCanvasOutput(
      raw,
      options("generate", {
        currentProject: { sourceName: "blink.c", source: previous },
      }),
    ),
  );
  for (const value of [
    source().replace("//- End AI globals", "//- End other"),
    source().replace(
      "//- End AI globals",
      "//+ Begin nested\n//- End nested\n//- End AI globals",
    ),
    source() + "//X temporary instructions\n",
  ])
    assert.throws(() => validateSource(value, parseProjectResources(yaml())));
});
test("markers inside C literals and block comments are ignored and quoted includes remain usable", () => {
  const value = source(
    'const char *text = "//+ Begin fake user region\\n//- End fake user region";\n/*\n//+ Begin fake\n//- End fake\n*/',
  );
  assert.equal(codeRegions(value).length, 7);
  assert.doesNotThrow(() =>
    validateSource(value, parseProjectResources(yaml())),
  );
  const quoted = value.replace(
    "#include <xc.h>",
    '#include <xc.h>\n#include "user.h"',
  );
  const resources = parseProjectResources(yaml());
  resources.software_dependencies.includes.push('#include "user.h"');
  assert.doesNotThrow(() => validateSource(quoted, resources));
  const continued = source(
    'const char *text = "hello\\\n//+ Begin fake user region";',
  );
  assert.equal(codeRegions(continued).length, 7);
});
test("descriptions use actual C and cannot carry resource or source changes", () => {
  const raw = generation();
  raw.action = "describe";
  raw.project.source = null;
  raw.project.resources = null;
  raw.project.guide = {
    name: "blink (description).md",
    locale: "en",
    content: "# GPIO\nPA3 is configured as output.",
  };
  const opts = options("describe", {
    currentProject: {
      sourceName: "blink.c",
      source: source(),
      guideName: "blink (description).md",
      guide: "",
    },
  });
  assert.equal(
    validateCanvasOutput(raw, opts).project.guide.name,
    "blink (description).md",
  );
  assert.throws(() => validateCanvasOutput(raw, options("describe")));
  raw.project.source = generation().project.source;
  assert.throws(() => validateCanvasOutput(raw, opts));
});

test("confirmed alternative output names use one complete safe pair from the specification", () => {
  const specification = canvas().markdown.replace(
    "Project version - Ver.1.0",
    "Project version - Ver.1.0\nC program file - firmware.c\nProject resources file - allocations.yaml",
  );
  const raw = generation();
  raw.canvas.markdown = specification;
  raw.project.source.name = "firmware.c";
  raw.project.resources.name = "allocations.yaml";
  assert.doesNotThrow(() =>
    validateCanvasOutput(
      raw,
      options("generate", { canvas: canvas({ markdown: specification }) }),
    ),
  );
  for (const invalid of [
    specification.replace("\nProject resources file - allocations.yaml", ""),
    specification.replace("allocations.yaml", "../allocations.yaml"),
    specification + "\nC program file - another.c",
  ]) {
    const broken = structuredClone(raw);
    broken.canvas.markdown = invalid;
    assert.throws(() =>
      validateCanvasOutput(
        broken,
        options("generate", { canvas: canvas({ markdown: invalid }) }),
      ),
    );
  }
});

test("canonical pin declarations agree with the selected physical package without constraining unrelated resource shapes", () => {
  const device = {
    pinouts: {
      "SOIC-14": { pins: { PB1: 8, PA3: 13 } },
      "VQFN-20": { pins: { PB1: 14, PC2: 5 } },
    },
  };
  const target = { mcu: "attiny1624", packageName: "SOIC-14", device };
  const content = yaml().replace(
    "hardware_resources: {}",
    "hardware_resources:\n  gpio:\n    led:\n      pin_symbol: PB1\n      package_pin: 8\n      port: B\n      port_pin: 1\n  future_peripheral:\n    port: opaque_bus_label\n    arbitrary_modes:\n      - mode: custom\n",
  );
  assert.doesNotThrow(() => parseProjectResources(content, target));
  assert.doesNotThrow(() =>
    parseProjectResources(content.replace("port: B", "port: PORTB"), target),
  );
  assert.doesNotThrow(() =>
    parseProjectResources(
      content.replace("      package_pin: 8\n", ""),
      target,
    ),
  );
  assert.doesNotThrow(() =>
    parseProjectResources(
      content.replace("      pin_symbol: PB1\n", ""),
      target,
    ),
  );
  assert.doesNotThrow(() => parseProjectResources(yaml(), target));
  for (const invalid of [
    content.replace("pin_symbol: PB1", "pin_symbol: PC2"),
    content.replace("package_pin: 8", "package_pin: 14"),
    content.replace("port: B", "port: A"),
    content.replace("port_pin: 1", "port_pin: 3"),
    content.replace("port_pin: 1", "port_pin: 8"),
    content.replace("pin_symbol: PB1", "pin_symbol: PA3"),
  ])
    assert.throws(() => parseProjectResources(invalid, target));
  const differentPackage = content.replace(
    "package: SOIC-14",
    "package: VQFN-20",
  );
  assert.throws(() =>
    parseProjectResources(differentPackage, {
      ...target,
      packageName: "VQFN-20",
    }),
  );
  assert.doesNotThrow(() =>
    parseProjectResources(
      differentPackage.replace("package_pin: 8", "package_pin: 14"),
      { ...target, packageName: "VQFN-20" },
    ),
  );
});

test("nested PORT pin keys bind physical_pin and package_pin aliases to the selected package", () => {
  const target = {
    mcu: "attiny1624",
    packageName: "SOIC-14",
    device: { pinouts: { "SOIC-14": { pins: { PB1: 8, PA6: 4 } } } },
  };
  const content = yaml().replace(
    "hardware_resources: {}",
    "hardware_resources:\n  PORTB:\n    pins:\n      PB1:\n        physical_pin: 8\n        direction: output\n        external_driver:\n          port: opaque_bus_label\n  future_peripheral:\n    port: opaque_bus_label\n    arbitrary_modes:\n      - mode: custom\n",
  );
  assert.doesNotThrow(() => parseProjectResources(content, target));
  assert.doesNotThrow(() =>
    parseProjectResources(
      content.replace("physical_pin: 8", "physical_pin: 8\n        package_pin: 8"),
      target,
    ),
  );
  assert.doesNotThrow(() =>
    parseProjectResources(
      content.replace("physical_pin: 8", "package_pin: 8"),
      target,
    ),
  );
  for (const invalid of [
    // Pin 4 exists, but it belongs to PA6 rather than the enclosing PB1.
    content.replace("physical_pin: 8", "physical_pin: 4"),
    content.replace("physical_pin: 8", "physical_pin: 8\n        package_pin: 4"),
    content.replace("physical_pin: 8", "physical_pin: 8\n        pin_symbol: PA6"),
    content.replace("physical_pin: 8", "physical_pin: 8\n        port: A"),
    content.replace("physical_pin: 8", "physical_pin: 8\n        port_pin: 4"),
    content.replace("direction: output", "direction: output\n        coordinates:\n          physical_pin: 4"),
    content.replace("PB1:", "PB4:"),
    content.replace("PORTB:", "PORTA:"),
  ])
    assert.throws(() => parseProjectResources(invalid, target));
});

test("flat physical_pin aliases retain explicit coordinate and package validation", () => {
  const target = {
    mcu: "attiny1624",
    packageName: "SOIC-14",
    device: { pinouts: { "SOIC-14": { pins: { PB1: 8, PA6: 4 } } } },
  };
  const content = yaml().replace(
    "hardware_resources: {}",
    "hardware_resources:\n  led:\n    port: B\n    port_pin: 1\n    physical_pin: 8",
  );
  assert.doesNotThrow(() => parseProjectResources(content, target));
  for (const physical of [4, 9, "eight"])
    assert.throws(() =>
      parseProjectResources(
        content.replace("physical_pin: 8", `physical_pin: ${physical}`),
        target,
      ),
    );
});
