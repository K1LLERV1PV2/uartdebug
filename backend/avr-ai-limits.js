"use strict";

const MAX_DOCUMENTATION_LOOKUPS = 24;
const MAX_COMPILE_REPAIR_ATTEMPTS = 2;
const MAX_PROVIDER_RESPONSES =
  1 + MAX_DOCUMENTATION_LOOKUPS + MAX_COMPILE_REPAIR_ATTEMPTS + 2; // workspace and research handoffs
const MAX_PROVIDER_TIMEOUT_MS = 300_000;
const providerStreamDeadlineMs = timeoutMs => Math.min(600_000, timeoutMs * 4);

module.exports = {
  MAX_DOCUMENTATION_LOOKUPS,
  MAX_COMPILE_REPAIR_ATTEMPTS,
  MAX_PROVIDER_RESPONSES,
  MAX_PROVIDER_TIMEOUT_MS,
  providerStreamDeadlineMs,
};
