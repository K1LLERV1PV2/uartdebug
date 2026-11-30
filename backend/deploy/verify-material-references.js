"use strict";

const { createMaterialIndex, CONTENT_LIMIT } = require("../avr-methodology");

// Run before activating a materials release. File hashes alone cannot prove
// that the assistant can follow the index's headings, YAML paths and cursors.
function verifyMaterialReferences(materials) {
  const index = createMaterialIndex(materials);
  const sources = new Map(materials.documents.map(document => [document.id, Buffer.from(document.text)]));
  const references = new Map(materials.documents.map(document =>
    [JSON.stringify([document.id, ""]), { documentId: document.id, selector: "", topic: "file" }]));
  let catalogPages = 0, contentPages = 0;
  for (const topic of materials.indexTopics || []) {
    const direct = index.lookup({ operation: "read", documentId: topic.id });
    const part = direct.results?.[0];
    if (!direct.ok || !part?.text || !topic.locations.some(location => location.documentId === part.documentId &&
        (location.kind === "file" || location.selector === part.sectionIds[0]))) {
      const location = topic.locations[0];
      throw Error(`Unreadable indexed topic: ${topic.id}: ${location?.documentId}#${location?.selector} (${direct.code || "missing topic content"})`);
    }
    let cursor = "";
    const cursors = new Set(), locations = [];
    do {
      if (cursors.has(cursor)) throw Error(`Repeated topic catalog continuation: ${topic.id} ${cursor}`);
      cursors.add(cursor);
      const result = index.lookup({ operation: "catalog", documentId: topic.id, sectionId: cursor });
      if (!result.ok) throw Error(`Unreadable topic catalog: ${topic.id} (${result.code})`);
      locations.push(...result.topic.locations);
      cursor = result.topic.nextSectionId;
      catalogPages++;
    } while (cursor);
    if (JSON.stringify(locations) !== JSON.stringify(topic.locations)) {
      throw Error(`Incomplete topic catalog: ${topic.id}`);
    }
    for (const location of locations) {
      const selector = location.kind === "file" ? "" : location.selector;
      references.set(JSON.stringify([location.documentId, selector]), { ...location, selector, topic: topic.id });
    }
  }
  for (const reference of references.values()) {
    const { documentId, selector, topic } = reference;
    const source = sources.get(documentId);
    let cursor = selector, previousEnd;
    const cursors = new Set();
    do {
      const name = `${topic}: ${documentId}#${cursor}`;
      if (cursors.has(cursor)) throw Error(`Repeated content continuation: ${name}`);
      cursors.add(cursor);
      const result = index.lookup({ operation: "read", documentId, sectionId: cursor });
      if (!result.ok) throw Error(`Unreadable indexed reference: ${name} (${result.code})`);
      const part = result.results[0];
      const text = Buffer.from(part.text);
      if (!source || part.documentId !== documentId || text.length > CONTENT_LIMIT ||
          !Number.isSafeInteger(part.startByte) || !Number.isSafeInteger(part.endByte) ||
          part.startByte < 0 || part.endByte < part.startByte || part.endByte > source.length ||
          (previousEnd !== undefined && part.startByte !== previousEnd) ||
          !source.subarray(part.startByte, part.endByte).equals(text) || (selector && !text.length) ||
          (!selector && previousEnd === undefined && part.startByte !== 0)) {
        throw Error(`Invalid indexed source range: ${name}`);
      }
      previousEnd = part.endByte;
      cursor = result.nextSectionId;
      contentPages++;
    } while (cursor);
    if (!selector && previousEnd !== source.length) throw Error(`Incomplete source file: ${documentId}`);
  }
  return { topics: materials.indexTopics?.length || 0, references: references.size, catalogPages, contentPages };
}

module.exports = { verifyMaterialReferences };
