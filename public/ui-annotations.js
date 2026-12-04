(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.UartDebugAnnotations = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";
  // Only saved drafts use this envelope. Model input is ordinary quoted text.
  const PREFIX = "<!-- uartdebug-draft-annotations:v1 -->\n";
  const LIMITS = Object.freeze({ count: 8, quote: 4096, comment: 2048, references: 10 * 1024, draft: 16 * 1024 });
  const encoder = new TextEncoder();
  const bytes = value => encoder.encode(value).length;
  const kinds = new Set(["code", "specification", "description", "chat", "uart", "notification", "panel"]);
  const clean = value => typeof value === "string" ? value.replace(/\r\n?/g, "\n").replace(/\0/g, "") : "";
  const field = (value, maximum = 256) => typeof value === "string" && bytes(value) <= maximum && !/[\u0000-\u001f\u007f]/.test(value);

  function normalize(value) {
    const source = value?.source;
    if (!source || !kinds.has(source.kind) || !field(source.label, 768) || !source.label.trim() ||
        !["projectId", "file", "messageId"].every(key => source[key] === undefined || field(source[key], 512)) ||
        !["fromLine", "toLine"].every(key => source[key] === undefined || Number.isSafeInteger(source[key]) && source[key] > 0) ||
        typeof value.quote !== "string" || !value.quote.trim() || value.quote.includes("\0") || bytes(value.quote) > LIMITS.quote ||
        typeof (value.comment ?? "") !== "string" || bytes(value.comment || "") > LIMITS.comment) {
      throw new RangeError("Select a shorter fragment (up to 4 KiB) and keep its comment under 2 KiB.");
    }
    return { source: Object.fromEntries(["kind", "label", "projectId", "file", "messageId", "fromLine", "toLine"]
      .filter(key => source[key] !== undefined).map(key => [key, source[key]])), quote: clean(value.quote), comment: clean(value.comment || "") };
  }

  function encode(annotations, text) {
    const items = annotations.map(normalize);
    if (items.length > LIMITS.count || bytes(JSON.stringify(items)) > LIMITS.references) {
      throw new RangeError("Keep up to 8 annotations and 10 KiB of quoted text and comments per message.");
    }
    const value = items.length ? PREFIX + JSON.stringify({ annotations: items, text: clean(text) }) : clean(text);
    if (bytes(value) > LIMITS.draft) throw new RangeError("This message and its annotations reached the 16 KiB limit. Shorten a quote or your message.");
    return value;
  }

  function decode(value) {
    const text = clean(value);
    if (text.startsWith(PREFIX)) {
      try {
        const parsed = JSON.parse(text.slice(PREFIX.length));
        if (!Array.isArray(parsed.annotations) || typeof parsed.text !== "string") throw new TypeError();
        const annotations = parsed.annotations.map(normalize);
        encode(annotations, parsed.text);
        return { annotations, text: parsed.text };
      } catch { /* Preserve an invalid or manually entered envelope as ordinary text. */ }
    }
    return { annotations: [], text };
  }

  function message(annotations, text) {
    encode(annotations, text);
    const result = [...annotations.map(normalize).map(item => {
      const label = item.source.label.replace(/[\\`*_{}[\]<>]/g, "\\$&");
      const fence = "`".repeat(Math.max(2, ...(item.quote.match(/`+/g) || []).map(run => run.length)) + 1);
      const language = item.source.kind === "code" ? "c" : "text";
      return `> **Source: ${label}**\n>\n> ${fence}${language}\n` +
        item.quote.split("\n").map(line => `> ${line}`).join("\n") + `\n> ${fence}` +
        (item.comment.trim() ? `\n\n${item.comment}` : "");
    }), clean(text)].filter(Boolean).join("\n\n");
    if (bytes(result) > LIMITS.draft) throw new RangeError("The quoted message is too long. Shorten a quote or your message.");
    return result;
  }

  function decorateMessage(container) {
    for (const quote of container.querySelectorAll("blockquote")) {
      for (const snapshot of quote.querySelectorAll("pre")) {
        const heading = snapshot.previousElementSibling;
        if (heading?.tagName !== "P" || !heading.firstElementChild?.matches("strong") ||
            !heading.firstElementChild.textContent.startsWith("Source: ")) continue;
        snapshot.classList.add("ui-annotation-snapshot", "ui-scroll-region");
        snapshot.tabIndex = 0;
        snapshot.setAttribute("aria-label", "Quoted source text");
      }
    }
  }

  function createComposer({ form, input, onChange, onOpen }) {
    const document = form.ownerDocument;
    const list = document.createElement("div");
    list.className = "ui-annotations ui-scroll-region";
    list.setAttribute("aria-label", "Message annotations");
    list.hidden = true;
    const status = document.createElement("p");
    status.className = "ui-annotation-status";
    status.setAttribute("role", "status");
    status.hidden = true;
    form.prepend(list, status);
    let items = [];

    function report(error) { status.textContent = error.message || String(error); status.hidden = false; }
    function commit(next) {
      try { encode(next, input.value); message(next, input.value); }
      catch (error) { report(error); return false; }
      const previous = items;
      items = next;
      if (onChange?.() === false) { items = previous; return false; }
      status.hidden = true;
      return true;
    }
    function render() {
      list.replaceChildren();
      list.hidden = !items.length;
      for (const [index, item] of items.entries()) {
        const card = document.createElement("section");
        card.className = "ui-annotation";
        const header = document.createElement("div");
        header.className = "ui-annotation-header";
        const source = document.createElement("button");
        source.type = "button";
        source.className = "ui-annotation-source";
        source.textContent = item.source.label;
        source.setAttribute("aria-label", `Go to source: ${item.source.label}`);
        source.addEventListener("click", () => onOpen?.(item));
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "ui-icon-button ui-icon-button--quiet ui-annotation-remove";
        remove.textContent = "×";
        remove.setAttribute("aria-label", `Remove annotation ${index + 1}`);
        remove.addEventListener("click", () => {
          if (commit(items.filter((_, position) => position !== index))) { render(); input.focus({ preventScroll: true }); }
        });
        header.append(source, remove);
        const quote = document.createElement("blockquote");
        quote.className = "ui-annotation-quote ui-scroll-region";
        quote.textContent = item.quote;
        const comment = document.createElement("textarea");
        comment.className = "ui-text-input ui-annotation-comment ui-scroll-region";
        comment.rows = 1;
        comment.maxLength = LIMITS.comment;
        comment.placeholder = "Add a comment…";
        comment.setAttribute("aria-label", `Comment on annotation ${index + 1}`);
        comment.value = item.comment;
        comment.addEventListener("input", () => {
          if (!commit(items.map((entry, position) => position === index ? { ...entry, comment: comment.value } : entry))) {
            comment.value = items[index].comment;
          }
        });
        // Comments are multiline. Only the main composer submits on Enter.
        comment.addEventListener("keydown", event => { if (event.key === "Enter") event.stopPropagation(); });
        card.append(header, quote, comment);
        list.append(card);
      }
    }
    return Object.freeze({
      load(value) { const draft = decode(value); items = draft.annotations; input.value = draft.text; status.hidden = true; render(); },
      value: () => encode(items, input.value),
      message: () => message(items, input.value),
      get count() { return items.length; },
      get summary() { return input.value.trim() || items.find(item => item.comment.trim())?.comment || items[0]?.quote || ""; },
      add(value) {
        try {
          const item = normalize(value);
          if (items.some(entry => JSON.stringify(entry.source) === JSON.stringify(item.source) && entry.quote === item.quote)) return true;
          if (!commit([...items, item])) return false;
          render(); input.focus({ preventScroll: true }); return true;
        } catch (error) { report(error); return false; }
      },
      report,
      destroy() { list.remove(); status.remove(); },
    });
  }

  function createSelection({ document, sources, getScope, onAdd, onError }) {
    const window = document.defaultView;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ui-action ui-action--compact ui-annotation-add";
    button.textContent = "Add to chat";
    button.setAttribute("aria-keyshortcuts", "Control+Shift+Enter Meta+Shift+Enter");
    button.hidden = true;
    button.dataset.tooltipDisabled = "";
    document.body.append(button);
    let captured = null, lastTarget = null, frame = null, dismissed = "";
    const listeners = [];
    const excluded = target => target?.closest?.(".project-chat-composer, .project-chat-edit, .ui-annotations, .ui-annotation-add, #projectAiAccountModal, input, select, button, [data-annotation-private]");
    function hide() { button.hidden = true; captured = null; }
    function update() {
      frame = null;
      if (excluded(lastTarget)) return hide();
      const selection = window.getSelection();
      for (const descriptor of sources()) {
        const element = descriptor.element;
        if (!element?.isConnected || !element.getClientRects().length) continue;
        let quote = "", rect = null, positions = {};
        const cm = descriptor.editor;
        // Contenteditable uses NBSP in its display DOM. A focused editor's
        // logical selection preserves the actual file's spaces and Markdown.
        if (cm?.hasFocus() && element.contains(lastTarget) && cm.somethingSelected()) {
          quote = cm.getSelection();
          const from = cm.getCursor("from"), to = cm.getCursor("to");
          positions = { fromLine: from.line + 1, toLine: to.line + 1 };
          const coords = cm.cursorCoords(to, "window");
          rect = { left: coords.left, right: coords.right, top: coords.top, bottom: coords.bottom };
        }
        if (!quote && selection?.rangeCount && !selection.isCollapsed) {
          const range = selection.getRangeAt(0);
          if (element.contains(range.startContainer) && element.contains(range.endContainer) && !excluded(range.startContainer.parentElement)) {
            quote = selection.toString(); rect = range.getBoundingClientRect();
          }
        }
        if (!quote.trim() || !rect || rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) continue;
        const source = { ...descriptor.source(), ...positions };
        if (positions.fromLine) source.label += ` · lines ${positions.fromLine}–${positions.toLine}`;
        if (dismissed === JSON.stringify([source, quote])) continue;
        dismissed = "";
        captured = { annotation: { source, quote, comment: "" }, scope: getScope() };
        button.hidden = false;
        const bounds = button.getBoundingClientRect();
        button.style.left = `${Math.max(8, Math.min(window.innerWidth - bounds.width - 8, rect.left))}px`;
        button.style.top = `${Math.max(8, Math.min(window.innerHeight - bounds.height - 8, rect.bottom + 6))}px`;
        return;
      }
      hide();
    }
    function schedule(event) {
      if (event?.key === "Escape") return;
      if (event?.target && ["pointerup", "keyup"].includes(event.type)) lastTarget = event.target;
      if (button.contains(lastTarget)) return;
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(update);
    }
    function add() {
      const item = captured;
      if (!item || item.scope !== getScope()) return hide();
      try {
        const annotation = normalize(item.annotation);
        if (onAdd(annotation) !== false) { lastTarget = document.activeElement; hide(); }
      } catch (error) { onError?.(error); }
    }
    function listen(target, type, handler, settings) {
      target.addEventListener(type, handler, settings);
      listeners.push(() => target.removeEventListener(type, handler, settings));
    }
    listen(document, "pointerup", schedule);
    listen(document, "keyup", schedule);
    listen(document, "selectionchange", schedule);
    listen(document, "pointerdown", event => {
      if (button.contains(event.target)) event.preventDefault();
      else { dismissed = ""; lastTarget = event.target; if (excluded(lastTarget)) hide(); }
    });
    listen(button, "click", add);
    listen(document, "keydown", event => {
      if (event.key === "Escape") {
        if (captured) dismissed = JSON.stringify([captured.annotation.source, captured.annotation.quote]);
        if (frame !== null) { window.cancelAnimationFrame(frame); frame = null; }
        hide();
      }
      if (event.key === "Enter" && event.shiftKey && (event.ctrlKey || event.metaKey)) {
        dismissed = "";
        lastTarget = event.target; update();
        if (captured && captured.scope === getScope()) { event.preventDefault(); event.stopPropagation(); add(); }
      }
    }, true);
    listen(window, "resize", hide);
    listen(document, "scroll", event => { if (captured && !button.contains(event.target)) schedule(); }, true);
    return Object.freeze({ hide, destroy() {
      if (frame !== null) window.cancelAnimationFrame(frame);
      for (const remove of listeners) remove();
      button.remove();
    } });
  }

  const TRANSFER_KEY = "uartdebug.annotation-transfer";
  function transfer(window, annotation) {
    const token = window.crypto.randomUUID();
    const record = JSON.stringify({ token, at: Date.now(), annotation: normalize(annotation) });
    // Keep the connected UART page alive. A fresh same-origin tab owns the
    // one-use session record, and has no opener access after initialization.
    const target = window.open("about:blank", "_blank");
    if (!target) throw new Error("Allow a new tab to open the project chat. The UART session has been kept open.");
    try {
      target.sessionStorage.setItem(TRANSFER_KEY, record);
      target.opener = null;
      target.location.replace("/avr#annotation=" + token);
    } catch (error) { target.close(); throw error; }
  }
  function consume(window) {
    if (!/^#annotation=[a-f0-9-]{36}$/.test(window.location.hash)) return null;
    const token = window.location.hash.slice(12);
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    try {
      const value = JSON.parse(window.sessionStorage.getItem(TRANSFER_KEY));
      window.sessionStorage.removeItem(TRANSFER_KEY);
      if (!value || value.token !== token) return null;
      if (!Number.isSafeInteger(value.at) || Date.now() - value.at > 5 * 60 * 1000 || value.at > Date.now()) return null;
      return normalize(value.annotation);
    } catch {
      try { window.sessionStorage.removeItem(TRANSFER_KEY); } catch { /* Storage may be disabled. */ }
      return null;
    }
  }
  return Object.freeze({ LIMITS, normalize, encode, decode, message, decorateMessage, createComposer, createSelection, transfer, consume });
});
