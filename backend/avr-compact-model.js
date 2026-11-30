"use strict";

const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");

const isMap = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = value => typeof value === "string" && !!value.trim();
const hash = value => createHash("sha256").update(value).digest("hex");
const ID = /^[a-z][a-z0-9_]*$/;
const HASH = /^[0-9a-f]{64}$/;
const FIELDS = {
  resource: "peripheral instance parts mode clock_ref port_pin package_pin connections constraints",
  parameter: "name value range calculation",
  register: "name resource_ref field operation value mask preserve_mask semantics condition basis",
  algorithm: "phase initial_state steps result",
  variable: "name c_type initial qualifiers storage scope_ref access",
  constant: "name c_type value qualifiers storage scope_ref",
  define: "name value parameters",
  include: "header",
  build_option: "name value tool",
  setting: "name value application resource_ref",
  function: "name return_type parameters algorithm_refs storage qualifiers",
  isr: "name vector algorithm_refs",
};
const REQUIRED = {
  resource: "peripheral instance", parameter: "name value", register: "resource_ref name operation",
  algorithm: "phase steps result", variable: "name c_type access", constant: "name c_type value",
  define: "name value", include: "header", build_option: "name value tool", setting: "name value application",
  function: "name return_type parameters algorithm_refs code_refs", isr: "name vector algorithm_refs code_refs",
};
const COMMON = "id kind purpose user_name origins references depends_on code_refs replaces_ref";
const CODE_KINDS = new Set(["function", "isr", "declaration", "define", "include", "pragma", "region", "other"]);

function sourceSnapshotMatcher(source) {
  if (!source.includes("\r"))
    return (text, record) => record.sha256 === record.text_ref && source.includes(text);

  const normalized = source.replace(/\r\n?/g, "\n");
  const offsets = new Uint32Array(normalized.length + 1);
  for (let pos = 0; pos < normalized.length; pos++) {
    const raw = offsets[pos];
    offsets[pos + 1] = raw + (source[raw] === "\r" && source[raw + 1] === "\n" ? 2 : 1);
  }
  const matched = new Set();
  return (text, record) => {
    const key = record.text_ref + record.sha256;
    if (matched.has(key)) return true;
    // Identical normalized excerpts may use different original line endings.
    for (let pos = normalized.indexOf(text); pos >= 0; pos = normalized.indexOf(text, pos + 1)) {
      const original = source.slice(offsets[pos], offsets[pos + text.length]);
      if (hash(original) === record.sha256) {
        matched.add(key);
        return true;
      }
      if (!text.length) break;
    }
    return false;
  };
}

function validateCompactModel(model, { invalid, matchesHeading, tasks, proposal, previous, source, sourceHash, checkPins,
  generationScope = [], pendingQuestions = [] }) {
  const ids = new Map();
  const references = [];
  const pins = [];
  const selected = new Set(generationScope);
  const partial = selected.size > 0;
  const roots = new Set();
  const details = new Map();
  const fragments = new Map();
  const previousFragments = new Map((Array.isArray(previous?.blocks) ? previous.blocks : [])
    .flatMap(block => Array.isArray(block?.fragments) ? block.fragments.filter(isMap).map(fragment => [fragment.id, fragment]) : []));
  if (partial && previous) {
    if (!Array.isArray(previous.blocks) || !Array.isArray(previous.shared))
      invalid("format", "requires a readable prior model for scoped generation");
    for (const [i, oldBlock] of previous.blocks.entries()) {
      const block = model.blocks[i];
      if (!block || !Array.isArray(oldBlock?.fragments) || oldBlock.id !== block.id)
        invalid("blocks", "must preserve existing block identifiers during scoped generation");
      for (const [j, oldFragment] of oldBlock.fragments.entries())
        if (!oldFragment || oldFragment.id !== block.fragments?.[j]?.id)
          invalid("blocks", "must preserve existing fragment identifiers during scoped generation");
    }
  }
  let owner;
  const allowed = (value, fields, path) => {
    if (!isMap(value) || Object.keys(value).some(key => !fields.split(" ").includes(key)))
      invalid(path, "must be a mapping containing only documented fields");
  };
  const list = (value, path) => {
    if (!Array.isArray(value)) invalid(path, "must be a list");
    return value;
  };
  const register = (id, type, path) => {
    if (typeof id !== "string" || !ID.test(id) || ids.has(id)) invalid(path, "must be a unique lowercase model identifier");
    ids.set(id, type);
  };
  const ref = (id, kind, path) => {
    references.push({ id, kind, path });
    if (owner && !["sources", "evidence", "fragment", "code"].includes(kind)) owner.links.push(id);
  };
  const refs = (value, kind, path) => {
    if (value !== undefined) list(value, path).forEach(id => ref(id, kind, path));
  };
  for (const section of ["sources", "evidence"]) {
    if (model[section] === undefined) continue;
    if (!isMap(model[section]) || !Object.keys(model[section]).length) invalid(section, "must be a nonempty registry");
    for (const [id, value] of Object.entries(model[section])) {
      register(id, section, section);
      if (section === "sources") {
        allowed(value, "path source_id version", section);
        if (!isText(value.path) || /^(?:\/|[A-Za-z]:)|\\|(?:^|\/)\.\.?(?:\/|$)/.test(value.path))
          invalid("sources", "must identify a repository-relative source path");
      } else {
        allowed(value, "source_ref locator usage adaptation", section);
        if (!isText(value.locator)) invalid("evidence", "must identify the section used");
        ref(value.source_ref, "sources", "evidence");
      }
    }
  }
  function steps(items, path, depth = 0) {
    if (depth > 32 || !list(items, path).length) invalid(path, "must contain a bounded sequence of steps");
    for (const item of items) {
      if (typeof item === "string") { ref(item, "element", path); continue; }
      allowed(item, "ref action refs when repeat steps", path);
      if (isText(item.action) === isText(item.ref) || (item.ref && item.steps)) invalid(path, "requires one action or referenced step");
      if (item.ref) ref(item.ref, "element", path);
      refs(item.refs, "element", path);
      if (item.steps) steps(item.steps, path, depth + 1);
    }
  }
  function element(value, path, shared, context) {
    if (typeof value.kind !== "string" || !Object.hasOwn(FIELDS, value.kind)) invalid(path + ".kind", "must identify a supported element kind");
    allowed(value, COMMON + " " + FIELDS[value.kind] + (shared ? " status" : ""), path);
    register(value.id, shared ? "shared" : "local", path + ".id");
    if (shared && !(proposal || partial ? ["proposed", "approved"] : ["approved"]).includes(value.status))
      invalid(path + ".status", "must specify the applicable agreement status");
    owner = { value, path, context, links: [] };
    details.set(value.id, owner);
    if (!shared && context.active) roots.add(value.id);
    const origins = value.origins;
    const pointers = isText(origins) ? [origins] : isMap(origins) && Object.values(origins).every(isText) ? Object.keys(origins) : [];
    if (!pointers.length) invalid(path + ".origins", "must identify task or code origins after inheritance");
    for (const pointer of pointers) {
      const found = /^(task|code):([a-z][a-z0-9_]*)$/.exec(pointer);
      if (!found) invalid(path + ".origins", "must contain task:<id> or code:<id> pointers");
      ref(found[2], found[1] === "task" ? "fragment" : "code", path + ".origins");
    }
    if (value.kind === "register" && value.operation !== undefined &&
        !["write", "set", "clear", "toggle", "read", "test", "wait", "preserve", "protected_write"].includes(value.operation))
      invalid(path + ".operation", "must be a documented register operation");
    if (value.kind === "algorithm" && value.phase !== undefined &&
        !["initialization", "start", "main_loop", "interrupt", "control", "stop"].includes(value.phase))
      invalid(path + ".phase", "must be a documented algorithm phase");
    refs(value.references, "evidence", path + ".references");
    refs(value.depends_on, "element", path + ".depends_on");
    refs(value.algorithm_refs, "algorithm", path + ".algorithm_refs");
    refs(value.code_refs, "code", path + ".code_refs");
    for (const key of ["scope_ref", "resource_ref", "clock_ref", "replaces_ref"]) {
      if (value[key] !== undefined) ref(value[key], { scope_ref: "function|isr", resource_ref: "resource" }[key] || "element", path + "." + key);
    }
    if (value.kind === "variable" && value.access !== undefined) for (const entry of list(value.access, path + ".access"))
      ref(entry?.context_ref, "algorithm|function|isr", path + ".access");
    if (value.kind === "parameter" && value.calculation?.inputs !== undefined) {
      if (!isMap(value.calculation.inputs)) invalid(path + ".calculation", "requires named inputs");
      for (const id of Object.values(value.calculation.inputs)) ref(id, "parameter|constant", path + ".calculation");
    }
    if (value.kind === "resource" && value.connections !== undefined) for (const entry of list(value.connections, path + ".connections"))
      ref(entry?.target_ref, "resource", path + ".connections");
    if (value.basis?.ref) ref(value.basis.ref, "register", path + ".basis");
    if (value.kind === "algorithm" && value.steps !== undefined) steps(value.steps, path + ".steps");
    if (value.kind === "resource" && (value.port_pin != null || value.package_pin != null)) {
      if (!/^P[A-Z][0-7]$/.test(value.port_pin) || !Number.isSafeInteger(value.package_pin))
        invalid(path + ".port_pin", "requires an exact port pin and package pin number");
      pins.push({ pin_symbol: value.port_pin, package_pin: value.package_pin });
    }
    owner = null;
  }
  function elements(values, path, defaults, shared, context) {
    list(values, path).forEach((item, index) => {
      const at = path + "[" + index + "]";
      if (!isMap(item)) invalid(at, "must contain an element or group");
      if (!Object.hasOwn(item, "group")) return element({ ...defaults, ...item }, at, shared, context);
      allowed(item, "group defaults items", at);
      if (!Object.hasOwn(FIELDS, item.group)) invalid(at + ".group", "must identify the kind of its items");
      if (item.defaults !== undefined) allowed(item.defaults,
        "origins references resource_ref basis" + (shared ? " status" : ""), at + ".defaults");
      if (!list(item.items, at + ".items").length) invalid(at + ".items", "must contain at least one element");
      item.items.forEach((part, i) => {
        const partPath = at + ".items[" + i + "]";
        if (!isMap(part) || Object.hasOwn(part, "kind")) invalid(partPath, "must inherit kind from the group");
        element({ ...defaults, ...item.defaults, ...part, kind: item.group }, partPath, shared, context);
      });
    });
  }
  model.blocks.forEach((block, i) => {
    const path = "blocks[" + i + "]";
    allowed(block, "id title fragments", path);
    register(block.id, "block", path + ".id");
    const task = tasks[i];
    if (!task || !matchesHeading(block.title, task.heading)) invalid(path + ".title", "must match the corresponding task heading");
    if (list(block.fragments, path + ".fragments").length !== task.fragments.length)
      invalid(path + ".fragments", "must follow the task fragments");
    block.fragments.forEach((fragment, j) => {
      const at = path + ".fragments[" + j + "]";
      allowed(fragment, "id title user_name solution proposed_revision", at);
      register(fragment.id, "fragment", at + ".id");
      const taskFragment = task.fragments[j];
      const active = !proposal && (!partial || selected.has(fragment.id));
      const pending = pendingQuestions.some(heading => !heading || heading.line === task.heading.line ||
        heading.line === taskFragment.heading.line || (heading.level === 4 && heading.parents?.[1] === taskFragment.heading.title &&
        heading.parents?.[0] === task.heading.title));
      const context = { active, pending, agreed: taskFragment.agreed && !fragment.proposed_revision };
      fragments.set(fragment.id, context);
      if (!matchesHeading(fragment.title, taskFragment.heading)) invalid(at + ".title", "must match its task heading");
      if (active && (!fragment.solution || pending || !context.agreed)) invalid(at + ".solution", "requires a resolved and approved solution for this generation scope");
      if (!active && partial && previousFragments.has(fragment.id) && !isDeepStrictEqual(previousFragments.get(fragment.id), fragment))
        invalid(at, "must preserve the existing fragment outside the selected generation scope");
      if (fragment.proposed_revision && (active || fragment.solution?.status !== "approved"))
        invalid(at + ".proposed_revision", "requires a proposal phase and existing approved solution");
      for (const key of ["solution", "proposed_revision"]) {
        const solution = fragment[key];
        if (solution === undefined) continue;
        const here = at + "." + key;
        allowed(solution, "status elements defaults shared_refs" + (key === "proposed_revision" ? " retained_refs" : ""), here);
        if (!["proposed", "approved"].includes(solution.status) ||
            (active && solution.status !== "approved") || (key === "proposed_revision" && solution.status !== "proposed") ||
            (solution.status === "approved" && !task.fragments[j].agreed)) invalid(here + ".status", "must reflect the agreed task decision");
        if (solution.defaults !== undefined) allowed(solution.defaults, "origins references", here + ".defaults");
        refs(solution.shared_refs, "shared", here + ".shared_refs");
        refs(solution.retained_refs, "local", here + ".retained_refs");
        elements(solution.elements, here + ".elements", { origins: "task:" + fragment.id, ...solution.defaults }, false,
          { ...context, agreed: context.agreed && solution.status === "approved" });
        if (active) for (const id of solution.shared_refs || []) roots.add(id);
        if (active && !solution.elements.length && !solution.shared_refs?.length)
          invalid(here + ".elements", "must describe the approved implementation or reference its shared elements");
      }
    });
  });
  for (const id of selected) if (!fragments.has(id)) invalid("blocks", "must contain every requested generation fragment");
  elements(model.shared, "shared", {}, true, null);
  allowed(model.code, "observed_sha256 objects texts", "code");
  if (model.code.texts !== undefined) {
    if (!isMap(model.code.texts)) invalid("code.texts", "must be a mapping of snapshot checksums to text");
    for (const [key, value] of Object.entries(model.code.texts))
      if (typeof value !== "string" || value.includes("\r") || hash(value) !== key)
        invalid("code.texts", "must match the normalized UTF-8 snapshot text checksums");
  }
  const matchesSource = sourceSnapshotMatcher(source);
  function snapshot(record, path, current = false) {
    allowed(record, "selector text_ref sha256", path);
    if (!isText(record.selector?.match) || !HASH.test(record.sha256) || !Object.hasOwn(model.code.texts || {}, record.text_ref))
      invalid(path, "requires a structural selector, a stored text reference and original checksum");
    if (record.selector.parent_ref) ref(record.selector.parent_ref, "code", path + ".selector.parent_ref");
    if (current && (!source || !matchesSource(model.code.texts[record.text_ref], record)))
      invalid(path, "must match the observed bytes of the supplied C source");
  }
  if (!source && model.code.objects.length && (!previous || !isDeepStrictEqual(previous.code, model.code)))
    invalid("code.objects", "cannot record a new observation before C exists");
  const priorCode = new Map((Array.isArray(previous?.code?.objects) ? previous.code.objects : [])
    .filter(isMap).map(item => [item.id, item]));
  model.code.objects.forEach((item, index) => {
    const path = "code.objects[" + index + "]";
    allowed(item, "id kind checked observed", path);
    register(item.id, "code", path + ".id");
    if (!CODE_KINDS.has(item.kind) || (!item.checked && !item.observed)) invalid(path, "requires a valid code kind and snapshot or observation");
    const retained = priorCode.get(item.id);
    if (item.checked) {
      if (!isDeepStrictEqual(item.checked, retained?.checked)) invalid(path + ".checked", "must retain the previously verified snapshot until a semantic check");
      snapshot(item.checked, path + ".checked");
    }
    if (!item.observed) return;
    const { state, candidates, note } = item.observed;
    if (!["unchanged", "added", "modified", "deleted", "ambiguous"].includes(state) ||
        (state === "added" && item.checked) || (["unchanged", "modified", "deleted"].includes(state) && !item.checked) ||
        (state === "ambiguous" && !isText(note))) invalid(path + ".observed", "requires a documented observation state");
    const current = !(proposal && retained && isDeepStrictEqual(retained.observed, item.observed) && previous.code.observed_sha256 !== sourceHash);
    if (candidates === "checked" && state === "unchanged" && item.checked) {
      snapshot(item.checked, path + ".checked", current);
      return;
    }
    if (!Array.isArray(candidates) || (state === "deleted" && candidates.length) ||
        (["unchanged", "added", "modified"].includes(state) && candidates.length !== 1))
      invalid(path + ".observed.candidates", "must contain the candidates required for its observation state");
    candidates.forEach(candidate => snapshot(candidate, path + ".observed.candidates", current));
  });
  for (const { id, kind, path } of references) {
    const found = ids.get(id);
    if (!found || !(found === kind || (kind === "element" ? details.has(id) : kind.split("|").includes(details.get(id)?.value.kind))))
      invalid(path, "must reference an existing identifier of the appropriate kind");
  }
  const checked = new Set();
  const waiting = proposal ? [] : partial ? [...roots] : [...details.keys()];
  while (waiting.length) {
    const id = waiting.pop();
    if (checked.has(id)) continue;
    checked.add(id);
    const { value, context, path, links } = details.get(id);
    if (context ? !context.agreed || context.pending : value.status !== "approved" || value.replaces_ref)
      invalid(path, "depends on an unresolved proposal in the selected generation scope");
    for (const key of REQUIRED[value.kind].split(" ")) {
      if (value[key] == null || value[key] === "") invalid(path + "." + key, "is required for generation");
    }
    waiting.push(...links);
  }
  if (partial && previous) {
    for (const entry of previous.shared || []) {
      if (!isMap(entry) || (Object.hasOwn(entry, "group") && !Array.isArray(entry.items)))
        invalid("shared", "requires readable prior elements for scoped generation");
      const entries = Object.hasOwn(entry, "group") ? entry.items.map(item => ({
        ...entry.defaults, ...item, kind: entry.group,
      })) : [entry];
      for (const old of entries) {
        if (!checked.has(old.id) && !isDeepStrictEqual(old, details.get(old.id)?.value))
          invalid("shared", "must preserve prior shared elements outside the generation scope");
      }
    }
    const affectedCode = new Set();
    for (const id of checked) {
      const value = details.get(id).value;
      for (const codeId of value.code_refs || []) affectedCode.add(codeId);
      for (const pointer of typeof value.origins === "string" ? [value.origins] : Object.keys(value.origins || {}))
        if (pointer.startsWith("code:")) affectedCode.add(pointer.slice(5));
    }
    const code = new Map(model.code.objects.map(item => [item.id, item]));
    for (const [id, saved] of priorCode)
      if (!affectedCode.has(id) && !isDeepStrictEqual(saved, code.get(id)))
        invalid("code.objects", "must preserve existing records outside the generation scope");
  }
  if (model.code.observed_sha256 !== null && model.code.observed_sha256 !== sourceHash &&
      !(proposal && previous && isDeepStrictEqual(previous.code, model.code)))
    invalid("code.observed_sha256", "must match the current C bytes or be null");
  for (const key of ["task_matches_model", "code_matches_model"]) {
    const check = model.consistency_checks[key];
    if (!isMap(check) || check.status !== "not_checked" || check.scope !== null || check.sha256 !== null)
      invalid("consistency_checks." + key, "must use not_checked with null scope and checksum");
  }
  checkPins(pins);
}

module.exports = { validateCompactModel };
