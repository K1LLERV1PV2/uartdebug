(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.UartDebugReferenceState = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";

  const LIMITS = Object.freeze({ sources: 16, stateBytes: 8 * 1024, historyStates: 4,
    historyBytes: 32 * 1024, collectionBytes: 512 * 1024 });
  const encoder = new TextEncoder();
  const object = value => value && typeof value === "object" && !Array.isArray(value);
  const keys = (value, allowed) => Object.keys(value).every(key => allowed.includes(key));
  const text = (value, limit) => typeof value === "string" && !value.includes("\0") && encoder.encode(value).length <= limit;
  const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

  // These pointers are an optional retrieval aid. The server rereads each
  // source and checks its revision and digest before supplying its text.
  function normalize(value) {
    if (!object(value) || !keys(value, ["version", "materialVersion", "mcu", "packageName", "specificationHash", "sources"]) ||
        value.version !== 1 || !text(value.materialVersion, 128) || !value.materialVersion.trim() ||
        !text(value.mcu, 64) || !text(value.packageName, 64) || !digest(value.specificationHash) ||
        !Array.isArray(value.sources) || value.sources.length > LIMITS.sources) return null;
    try {
      if (encoder.encode(JSON.stringify(value)).length > LIMITS.stateBytes) return null;
    } catch { return null; }
    const seen = new Set(), sources = [];
    for (const source of value.sources) {
      if (!object(source) || !keys(source, ["documentId", "sectionId", "page", "sha256"]) ||
          !text(source.documentId, 1000) || !source.documentId.trim() || !text(source.sectionId, 1000) ||
          !Number.isSafeInteger(source.page) || source.page < 0 || !digest(source.sha256)) return null;
      const key = JSON.stringify([source.documentId, source.sectionId, source.page]);
      if (seen.has(key)) return null;
      seen.add(key);
      sources.push({ documentId: source.documentId, sectionId: source.sectionId, page: source.page, sha256: source.sha256 });
    }
    return { version: 1, materialVersion: value.materialVersion, mcu: value.mcu, packageName: value.packageName,
      specificationHash: value.specificationHash, sources };
  }

  return Object.freeze({ LIMITS, normalize });
});
