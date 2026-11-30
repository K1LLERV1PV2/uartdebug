"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  ACCOUNT_WORKSPACE_MAX_BYTES,
  AI_ACCESS_SCHEMA_VERSION,
  AiAccessError,
  CREDIT_NANO_USD,
  DEVICE_COOKIE,
  INSTALLATION_SECRET_HEADER,
  LONG_CONTEXT_THRESHOLD,
  MODEL_PRICES,
  SESSION_COOKIE,
  calculateUsageCostNanoUsd,
  createAiAccessService,
  normalizeUsage,
} = require("../backend/ai-access-service");
const { MAX_PROVIDER_RESPONSES } = require("../backend/avr-ai-limits");

test("GPT-6.1 Sol uses the current catalog while historical Terra rates remain available", async (t) => {
  const standard = calculateUsageCostNanoUsd({ inputTokens: 1200, cachedInputTokens: 800,
    cacheWriteTokens: 100, outputTokens: 55 });
  assert.equal(standard.costNanoUsd, 300 * 2000 + 800 * 100 + 100 * 2500 + 55 * 10000);
  const long = calculateUsageCostNanoUsd({ inputTokens: LONG_CONTEXT_THRESHOLD + 1, outputTokens: 1 });
  assert.equal(long.costNanoUsd, (LONG_CONTEXT_THRESHOLD + 1) * 4000 + 15000);
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  assert.equal(service.priceCatalogVersion, "2026-10-14");
  const login = await signIn(service, oauthClient, { code: "sol", sub: "sol-account", email: "sol@example.com" });
  const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse());
  const budget = await service.reserveAiBudget(context, { model: "gpt-6.1-sol", inputTokens: 100, maxOutputTokens: 1000, minOutputTokens: 10 });
  assert.equal(budget.model, "gpt-6.1-sol");
  const stored = service.database.prepare("SELECT model, version, output_nano_usd_per_token FROM price_catalog WHERE model = ?").get("gpt-6.1-sol");
  assert.equal(stored.version, "2026-10-14");
  assert.equal(stored.output_nano_usd_per_token, 10000);
  await service.releaseAiRequest(context, { providerCalled: false });
  assert.equal(MODEL_PRICES["gpt-5.6-terra"].outputNanoUsdPerToken, 12000);
});

function providerMetering(responses) {
  const normalized = responses.map((response) => ({
    provider: "openai", model: "gpt-5.6-terra", ...response,
    usage: normalizeUsage(response.usage),
  }));
  const usage = Object.fromEntries(Object.keys(normalized[0].usage).map((key) =>
    [key, normalized.reduce((total, response) => total + response.usage[key], 0)]));
  return { ...normalized.at(-1), usage, ...(normalized.length > 1 ? {responses: normalized} : {}) };
}

function unlimitedTestAccountHash(sub) {
  return crypto.createHmac("sha256", "identity-secret-for-tests-0123456789abcdef")
    .update(`google-sub\0${sub}`, "utf8").digest("base64url");
}

function assertUnlimitedQuota(quota) {
  assert.equal(quota.unlimited, true);
  for (const key of ["granted", "spent", "reserved", "remaining"]) {
    assert.equal(quota[key], null, `${key} must not present a finite unlimited allowance`);
  }
}

class MockResponse {
  constructor() {
    this.headers = new Map();
    this.statusCode = 200;
    this.writableEnded = false;
    this.body = "";
  }

  setHeader(name, value) {
    this.headers.set(String(name).toLowerCase(), value);
  }

  getHeader(name) {
    return this.headers.get(String(name).toLowerCase());
  }

  end(body = "") {
    this.body = String(body || "");
    this.writableEnded = true;
  }
}

class MockOAuthClient {
  constructor() {
    this.authorizationRequests = [];
    this.identities = new Map();
    this.verifyCalls = [];
    this.tokenCalls = [];
  }

  generateAuthUrl(options) {
    this.authorizationRequests.push({ ...options });
    const url = new URL("https://accounts.google.test/o/oauth2/v2/auth");
    url.searchParams.set("state", options.state);
    url.searchParams.set("nonce", options.nonce);
    url.searchParams.set("code_challenge", options.code_challenge);
    url.searchParams.set("code_challenge_method", options.code_challenge_method);
    return url.toString();
  }

  setIdentity(code, identity) {
    const authorization = this.authorizationRequests.at(-1);
    this.identities.set(code, {
      ...identity,
      nonce: authorization.nonce,
    });
  }

  async getToken(options) {
    this.tokenCalls.push({ ...options });
    if (!this.identities.has(options.code)) throw new Error("unknown code");
    return {
      tokens: {
        id_token: `raw-id-token-${options.code}`,
        access_token: `raw-access-token-${options.code}`,
        refresh_token: `raw-refresh-token-${options.code}`,
      },
    };
  }

  async verifyIdToken(options) {
    this.verifyCalls.push({ ...options });
    const code = String(options.idToken).replace("raw-id-token-", "");
    const payload = this.identities.get(code);
    if (!payload) throw new Error("unknown token");
    return { getPayload: () => ({ ...payload }) };
  }
}

function makeService(options = {}) {
  const oauthClient = options.oauthClient || new MockOAuthClient();
  const service = createAiAccessService({
    environment: {},
    googleAuthRequired: true,
    googleClientId: "google-client-id.apps.googleusercontent.com",
    googleClientSecret: "google-client-secret",
    identitySecret: "identity-secret-for-tests-0123456789abcdef",
    sessionSecret: "session-secret-for-tests--0123456789abcdef",
    publicBaseUrl: "https://uartdebug.test",
    databasePath: ":memory:",
    allowInMemoryDatabaseForTests: true,
    freeDeviceGrantCredits: "10",
    oauthClient,
    now: () => 1_800_000_000_000,
    ...options,
  });
  return { service, oauthClient };
}

function removeReceiptSchema(database) {
  database.exec(`DROP VIEW ai_request_usage; DROP TABLE provider_usage_receipts;
    ALTER TABLE inflight_requests DROP COLUMN extended_receipt_count;
    ALTER TABLE inflight_requests DROP COLUMN provider_step_started;`);
}

function request(cookie = "", headers = {}) {
  return {
    headers: {
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
  };
}

function setCookies(response) {
  const value = response.getHeader("set-cookie");
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function cookieHeader(response) {
  return setCookies(response)
    .map((cookie) => cookie.split(";", 1)[0])
    .join("; ");
}

function cookieValue(response, name) {
  const prefix = `${name}=`;
  const cookie = setCookies(response).find((item) => item.startsWith(prefix));
  return cookie ? cookie.slice(prefix.length).split(";", 1)[0] : "";
}

async function signIn(service, oauthClient, { cookie = "", code, sub, email, name }) {
  const startResponse = new MockResponse();
  const start = await service.beginGoogleLogin(request(cookie), startResponse);
  assert.equal(startResponse.statusCode, 302);
  const state = new URL(start.redirectUrl).searchParams.get("state");
  oauthClient.setIdentity(code, {
    sub,
    email,
    name,
    email_verified: true,
  });
  const callbackResponse = new MockResponse();
  const callbackResult = await service.completeGoogleLogin(
    request(cookieHeader(startResponse)),
    callbackResponse,
    `https://uartdebug.test/api/avr/ai/auth/google/callback?state=${encodeURIComponent(
      state
    )}&code=${encodeURIComponent(code)}`
  );
  assert.equal(callbackResponse.statusCode, 302);
  return {
    cookie: cookieHeader(callbackResponse),
    callbackResponse,
    startResponse,
    callbackResult,
  };
}

test("public mode authorizes without Google or persistent identity configuration", async (t) => {
  const service = createAiAccessService({ environment: {}, databasePath: ":memory:" });
  t.after(() => service.close());

  const context = await service.authorizeAiRequest(request(), new MockResponse());
  assert.equal(context.authorized, true);
  assert.equal(context.mode, "public");

  const response = new MockResponse();
  const status = await service.getPublicStatus(request(), response);
  assert.equal(response.statusCode, 200);
  assert.equal(status.mode, "public");
  assert.equal(status.authRequired, false);
  assert.equal(status.authenticated, false);
  assert.equal(status.accountKey, null);
  assert.equal(status.configured, true);
});

test("Google login uses state, nonce, PKCE and secure host-only cookies", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());

  const login = await signIn(service, oauthClient, {
    code: "first-code",
    sub: "raw-google-subject-123",
    email: "person@example.com",
    name: "  Давид\n Test  ",
  });
  const startCookie = setCookies(login.startResponse).find((cookie) =>
    cookie.startsWith(`${DEVICE_COOKIE}=`)
  );
  const sessionCookie = setCookies(login.callbackResponse).find((cookie) =>
    cookie.startsWith(`${SESSION_COOKIE}=`)
  );
  for (const cookie of [startCookie, sessionCookie]) {
    assert.match(cookie, /; Path=\//);
    assert.match(cookie, /; HttpOnly/);
    assert.match(cookie, /; Secure/);
    assert.match(cookie, /; SameSite=Lax/);
    assert.doesNotMatch(cookie, /; Domain=/i);
  }
  assert.equal(oauthClient.authorizationRequests[0].code_challenge_method, "S256");
  assert.match(oauthClient.authorizationRequests[0].code_challenge, /^[\w-]{43}$/);
  assert.ok(oauthClient.authorizationRequests[0].nonce);
  assert.ok(oauthClient.authorizationRequests[0].state);
  assert.deepEqual(oauthClient.authorizationRequests[0].scope, ["openid", "email", "profile"]);
  assert.equal(
    oauthClient.verifyCalls[0].audience,
    "google-client-id.apps.googleusercontent.com"
  );
  assert.ok(oauthClient.tokenCalls[0].codeVerifier);

  const account = service.database
    .prepare("SELECT account_hash, masked_email, display_name FROM google_accounts")
    .get();
  assert.notEqual(account.account_hash, "raw-google-subject-123");
  assert.equal(account.masked_email, "p***@e***.com");
  assert.equal(account.display_name, "Давид Test");
  assert.deepEqual(
    (await service.getPublicStatus(request(login.cookie), new MockResponse())).user,
    { displayName: "Давид Test", emailMasked: "p***@e***.com" }
  );
  const storedSession = service.database
    .prepare("SELECT session_hash FROM auth_sessions")
    .get();
  assert.notEqual(
    storedSession.session_hash,
    cookieValue(login.callbackResponse, SESSION_COOKIE)
  );
  const serializedRows = JSON.stringify({
    account,
    storedSession,
    oauth: service.database.prepare("SELECT * FROM oauth_transactions").all(),
  });
  assert.doesNotMatch(serializedRows, /raw-(?:id|access|refresh)-token/);
  assert.doesNotMatch(serializedRows, /raw-google-subject-123/);
});

test("Google profile updates use the verified identity without changing account credits", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const first = await signIn(service, oauthClient, {
    code: "profile-first", sub: "profile-account", email: "person@example.com", name: "David First",
  });
  service.database.exec("UPDATE google_accounts SET spent_nano_usd = 12345;");
  const before = service.database.prepare("SELECT * FROM google_accounts").get();
  const second = await signIn(service, oauthClient, {
    cookie: first.cookie, code: "profile-update", sub: "profile-account",
    email: "person@example.com", name: "  Давид\u0000  Новое имя  ",
  });
  const after = service.database.prepare("SELECT * FROM google_accounts").get();
  assert.deepEqual({ ...after }, { ...before, display_name: "Давид Новое имя" });
  assert.equal(service.database.prepare("SELECT COUNT(*) AS n FROM google_accounts").get().n, 1);
  assert.equal((await service.getPublicStatus(request(second.cookie), new MockResponse())).user.displayName, "Давид Новое имя");

  const missing = await signIn(service, oauthClient, {
    cookie: second.cookie, code: "profile-omitted", sub: "profile-account", email: "person@example.com",
  });
  assert.equal((await service.getPublicStatus(request(missing.cookie), new MockResponse())).user.displayName, "Давид Новое имя");
});

test("missing or malformed optional Google profile names do not prevent sign-in", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  for (const [index, name] of [undefined, { name: "Object" }, "\u0000\u007f", "я".repeat(257)].entries()) {
    const login = await signIn(service, oauthClient, {
      code: `optional-profile-${index}`, sub: `optional-profile-account-${index}`,
      email: "person@example.com", name,
    });
    const status = await service.getPublicStatus(request(login.cookie), new MockResponse());
    assert.equal(status.authenticated, true);
    assert.equal(status.user.displayName, "");
  }
});

test("editable names are shared by account, survive Google sign-in and leave workspace and credits unchanged", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const first = await signIn(service, oauthClient, {
    code: "editable-first", sub: "editable-account", email: "person@example.com", name: "Google Name",
  });
  const secondDevice = await signIn(service, oauthClient, {
    code: "editable-second-device", sub: "editable-account", email: "person@example.com", name: "Google Name",
  });
  const other = await signIn(service, oauthClient, {
    code: "editable-other", sub: "other-account", email: "other@example.com", name: "Other Person",
  });
  const context = service.authenticateAccountRequest(request(first.cookie), new MockResponse());
  assert.equal((await service.getPublicStatus(request(first.cookie), new MockResponse())).accountKey, context.accountKey);
  assert.equal(service.readAccountWorkspace(context).accountKey, context.accountKey);
  service.writeAccountWorkspace(context, "instruction", {
    baseRevision: 0, expectedAccountKey: context.accountKey,
    data: { schemaVersion: 2, revision: 1, markdown: "# Existing project", annotations: [] },
  });
  const beforeAccount = service.database.prepare("SELECT * FROM google_accounts WHERE account_hash = ?").get(context.accountHash);
  const beforeSessions = service.database.prepare("SELECT * FROM auth_sessions ORDER BY session_hash").all();
  const beforeWorkspace = service.database.prepare("SELECT * FROM account_workspace_snapshots").all();
  const saved = service.updateAccountProfile(context, { displayName: "  Давид Jose\u0301 👩‍💻  ", expectedAccountKey: context.accountKey });
  assert.equal(saved.accountKey, context.accountKey);
  assert.deepEqual(saved.user, { displayName: "Давид José 👩‍💻", emailMasked: "p***@e***.com" });
  assert.deepEqual({ ...service.database.prepare("SELECT * FROM google_accounts WHERE account_hash = ?").get(context.accountHash) },
    { ...beforeAccount, display_name_override: "Давид José 👩‍💻" });
  assert.deepEqual(service.database.prepare("SELECT * FROM auth_sessions ORDER BY session_hash").all(), beforeSessions);
  assert.deepEqual(service.database.prepare("SELECT * FROM account_workspace_snapshots").all(), beforeWorkspace);
  assert.equal((await service.getPublicStatus(request(secondDevice.cookie), new MockResponse())).user.displayName, "Давид José 👩‍💻");
  assert.equal((await service.getPublicStatus(request(other.cookie), new MockResponse())).user.displayName, "Other Person");
  const signedInAgain = await signIn(service, oauthClient, {
    cookie: first.cookie, code: "editable-relogin", sub: "editable-account", email: "person@example.com", name: "Updated Google Name",
  });
  assert.equal(signedInAgain.callbackResult.user.displayName, "Давид José 👩‍💻");
  assert.equal((await service.getPublicStatus(request(first.cookie), new MockResponse())).user.displayName, "Давид José 👩‍💻");
  assert.equal(service.database.prepare("SELECT display_name FROM google_accounts WHERE account_hash = ?").get(context.accountHash).display_name, "Updated Google Name");
  assert.deepEqual(service.updateAccountProfile(context, { displayName: "   ", expectedAccountKey: context.accountKey }).user,
    { displayName: "Updated Google Name", emailMasked: "p***@e***.com" });
});

test("editable names validate Unicode code points and reject malformed requests without changing the saved name", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  assert.throws(() => service.authenticateAccountRequest(request(), new MockResponse()),
    (error) => error.status === 401 && error.code === "google_sign_in_required");
  const login = await signIn(service, oauthClient, {
    code: "editable-validation", sub: "editable-validation-account", email: "person@example.com",
  });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  assert.equal(service.updateAccountProfile(context, { displayName: "محمد‌رضا", expectedAccountKey: context.accountKey }).user.displayName, "محمد‌رضا");
  assert.equal(service.updateAccountProfile(context, { displayName: "🦉".repeat(80), expectedAccountKey: context.accountKey }).user.displayName, "🦉".repeat(80));
  const before = service.database.prepare("SELECT * FROM google_accounts").get();
  for (const input of [null, [], "Name", {}, { displayName: null }, { displayName: 12 },
    { displayName: "Name", accountHash: context.accountHash }, { displayName: "🦉".repeat(81) },
    ...["Name\n", "Name\u0000", "Name\u007f", "Name\u0085", "Name\u2028", "Name\u202e", "Name\ud800", "Name\u200b"].map((displayName) => ({ displayName }))]) {
    const keyedInput = input && typeof input === "object" && !Array.isArray(input)
      ? { ...input, expectedAccountKey: context.accountKey } : input;
    assert.throws(() => service.updateAccountProfile(context, keyedInput),
      (error) => error.status === 400 && error.code === "invalid_display_name", JSON.stringify(input));
    assert.deepEqual(service.database.prepare("SELECT * FROM google_accounts").get(), before);
  }
  for (const expectedAccountKey of [undefined, null, 12, [], [context.accountKey], {}, "", "x".repeat(31), "x".repeat(129)]) {
    assert.throws(() => service.updateAccountProfile(context, { displayName: "Name", expectedAccountKey }),
      (error) => error.status === 400 && error.code === "expected_account_key_required");
    assert.deepEqual(service.database.prepare("SELECT * FROM google_accounts").get(), before);
  }
  assert.equal(service.updateAccountProfile(context, { displayName: "", expectedAccountKey: context.accountKey }).user.displayName, "");
});

test("a profile opened under account A cannot rename account B after a cookie-based account switch", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  assert.equal((await service.getPublicStatus(request(), new MockResponse())).accountKey, null);
  const loginA = await signIn(service, oauthClient, {
    code: "profile-switch-a", sub: "profile-switch-account-a", email: "a@example.com", name: "Account A",
  });
  const statusA = await service.getPublicStatus(request(loginA.cookie), new MockResponse());
  const contextA = service.authenticateAccountRequest(request(loginA.cookie), new MockResponse());
  assert.equal(statusA.accountKey, contextA.accountKey);
  assert.equal(statusA.accountKey, service.readAccountWorkspace(contextA).accountKey);
  const staleForm = { displayName: "Name intended for A", expectedAccountKey: statusA.accountKey };
  const loginB = await signIn(service, oauthClient, {
    cookie: loginA.cookie, code: "profile-switch-b", sub: "profile-switch-account-b", email: "b@example.com", name: "Account B",
  });
  const statusB = await service.getPublicStatus(request(loginB.cookie), new MockResponse());
  const contextB = service.authenticateAccountRequest(request(loginB.cookie), new MockResponse());
  assert.notEqual(statusB.accountKey, statusA.accountKey);
  assert.equal(statusB.accountKey, contextB.accountKey);
  assert.equal(statusB.accountKey, service.readAccountWorkspace(contextB).accountKey);
  const accountsBefore = service.database.prepare("SELECT * FROM google_accounts ORDER BY account_hash").all();
  assert.throws(() => service.updateAccountProfile(contextB, staleForm),
    (error) => error.status === 409 && error.code === "account_profile_account_mismatch");
  assert.deepEqual(service.database.prepare("SELECT * FROM google_accounts ORDER BY account_hash").all(), accountsBefore);
  assert.equal((await service.getPublicStatus(request(loginA.cookie), new MockResponse())).user.displayName, "Account A");
  assert.equal((await service.getPublicStatus(request(loginB.cookie), new MockResponse())).user.displayName, "Account B");
  assert.throws(() => service.updateAccountProfile(contextB, { displayName: "Name" }),
    (error) => error.status === 400 && error.code === "expected_account_key_required");
  const saved = service.updateAccountProfile(contextB, { displayName: "New B", expectedAccountKey: statusB.accountKey });
  assert.equal(saved.accountKey, statusB.accountKey);
  assert.equal(saved.user.displayName, "New B");
});

test("the shared account guard rejects forged, mismatched-device and expired session cookies", async (t) => {
  let timestamp = 1_800_000_000_000;
  const { service, oauthClient } = makeService({ now: () => timestamp, sessionTtlMs: 60_000 });
  t.after(() => service.close());
  const first = await signIn(service, oauthClient, {
    code: "guard-first", sub: "guard-account", email: "person@example.com", name: "Original Name",
  });
  const otherDevice = await signIn(service, oauthClient, {
    code: "guard-other-device", sub: "guard-other-account", email: "other@example.com", name: "Other Name",
  });
  const rejectCookie = (cookie) => assert.throws(
    () => service.authenticateAccountRequest(request(cookie), new MockResponse()),
    (error) => error.status === 401 && error.code === "google_sign_in_required"
  );
  rejectCookie(`${DEVICE_COOKIE}=forged-device-cookie; ${SESSION_COOKIE}=${cookieValue(first.callbackResponse, SESSION_COOKIE)}`);
  rejectCookie(`${DEVICE_COOKIE}=${cookieValue(first.callbackResponse, DEVICE_COOKIE)}; ${SESSION_COOKIE}=forged-session-cookie`);
  rejectCookie(`${DEVICE_COOKIE}=${cookieValue(otherDevice.callbackResponse, DEVICE_COOKIE)}; ${SESSION_COOKIE}=${cookieValue(first.callbackResponse, SESSION_COOKIE)}`);
  timestamp += 60_001;
  rejectCookie(otherDevice.cookie);
  assert.equal(service.database.prepare("SELECT COUNT(*) AS n FROM google_accounts WHERE display_name_override <> ''").get().n, 0);
});

test("Google login returns JSON for same-origin fetch while setting device identity", async (t) => {
  const { service } = makeService();
  t.after(() => service.close());
  const response = new MockResponse();
  const result = await service.beginGoogleLogin(
    request("", {
      accept: "application/json",
      [INSTALLATION_SECRET_HEADER]: "json-login-installation-secret",
    }),
    response
  );
  assert.equal(response.statusCode, 200);
  assert.equal(response.getHeader("location"), undefined);
  assert.equal(JSON.parse(response.body).redirectUrl, result.redirectUrl);
  assert.match(result.redirectUrl, /^https:\/\/accounts\.google\.test\//);
  assert.ok(cookieValue(response, DEVICE_COOKIE));
  assert.equal(
    service.database
      .prepare("SELECT COUNT(*) AS count FROM installation_aliases")
      .get().count,
    1
  );
});

test("Google callback is bound to the signed device cookie before token exchange", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const startResponse = new MockResponse();
  const start = await service.beginGoogleLogin(request(), startResponse);
  const state = new URL(start.redirectUrl).searchParams.get("state");
  oauthClient.setIdentity("stolen-code", {
    sub: "stolen-flow-subject",
    email: "stolen@example.com",
    email_verified: true,
  });

  await assert.rejects(
    service.completeGoogleLogin(
      request(),
      new MockResponse(),
      `https://uartdebug.test/api/avr/ai/auth/google/callback?state=${encodeURIComponent(
        state
      )}&code=stolen-code`
    ),
    (error) =>
      error instanceof AiAccessError &&
      error.status === 400 &&
      error.code === "oauth_device_mismatch"
  );
  assert.equal(oauthClient.tokenCalls.length, 0);
  assert.equal(
    service.database
      .prepare("SELECT COUNT(*) AS count FROM oauth_transactions")
      .get().count,
    1
  );
  assert.equal(
    service.database
      .prepare("SELECT COUNT(*) AS count FROM device_account_links")
      .get().count,
    0
  );
});

test("two Google accounts on one device share the device budget", async (t) => {
  const { service, oauthClient } = makeService({
    freeDeviceGrantCredits: "0.25",
  });
  t.after(() => service.close());

  const first = await signIn(service, oauthClient, {
    code: "account-one",
    sub: "google-account-one",
    email: "one@example.com",
  });
  const firstContext = await service.authorizeAiRequest(
    request(first.cookie),
    new MockResponse()
  );
  await service.reserveAiBudget(firstContext, {
    model: "gpt-5.6-terra",
    inputTokens: 100,
    maxOutputTokens: 0,
    minOutputTokens: 0,
  });
  await service.markAiProviderStarted(firstContext);
  const metering = await service.recordAiUsage(firstContext, {
    requestId: "request-one",
    provider: "openai",
    responseId: "resp-account-one",
    model: "gpt-5.6-terra-2026-08-01",
    usage: {
      inputTokens: 100,
      cacheWriteTokens: 100,
      outputTokens: 0,
    },
  });
  await service.releaseAiRequest(firstContext);
  assert.equal(metering.costNanoUsd, 250_000);
  assert.equal(metering.remainingCredits, 0);

  const second = await signIn(service, oauthClient, {
    cookie: first.cookie,
    code: "account-two",
    sub: "google-account-two",
    email: "two@example.com",
  });
  assert.equal(
    service.database.prepare("SELECT COUNT(*) AS count FROM devices").get().count,
    1
  );
  assert.equal(
    service.database
      .prepare("SELECT COUNT(*) AS count FROM device_account_links")
      .get().count,
    2
  );
  await assert.rejects(
    service.authorizeAiRequest(request(second.cookie), new MockResponse()),
    (error) =>
      error instanceof AiAccessError &&
      error.status === 429 &&
      error.code === "free_quota_exhausted"
  );

  const secondAccountOnNewDevice = await signIn(service, oauthClient, {
    cookie: "",
    code: "account-two-new-device",
    sub: "google-account-two",
    email: "two@example.com",
  });
  await assert.rejects(
    service.authorizeAiRequest(
      request(secondAccountOnNewDevice.cookie),
      new MockResponse()
    ),
    (error) =>
      error instanceof AiAccessError && error.code === "free_quota_exhausted"
  );
  const secondAccount = service.database
    .prepare("SELECT grant_nano_usd FROM google_accounts WHERE masked_email = ?")
    .get("t***@e***.com");
  assert.equal(secondAccount.grant_nano_usd, 0);
});

test("pre-linked accounts keep sharing their immutable source-device grant", async (t) => {
  const { service, oauthClient } = makeService({
    freeDeviceGrantCredits: "1",
    maxGlobalInFlight: 4,
  });
  t.after(() => service.close());

  const firstSourceLogin = await signIn(service, oauthClient, {
    code: "prelinked-source-account-one",
    sub: "prelinked-account-one",
    email: "prelinked-one@example.com",
  });
  await signIn(service, oauthClient, {
    cookie: firstSourceLogin.cookie,
    code: "prelinked-source-account-two",
    sub: "prelinked-account-two",
    email: "prelinked-two@example.com",
  });
  const prelinkedAccounts = service.database
    .prepare(
      `SELECT account_hash, grant_source_device_id, grant_nano_usd
         FROM google_accounts ORDER BY account_hash`
    )
    .all();
  assert.equal(prelinkedAccounts.length, 2);
  assert.equal(
    prelinkedAccounts[0].grant_source_device_id,
    prelinkedAccounts[1].grant_source_device_id
  );
  assert.equal(prelinkedAccounts[0].grant_nano_usd, 1_000_000);
  assert.equal(prelinkedAccounts[1].grant_nano_usd, 1_000_000);
  const sourceDeviceId = prelinkedAccounts[0].grant_source_device_id;

  const firstMovedLogin = await signIn(service, oauthClient, {
    code: "prelinked-account-one-moved",
    sub: "prelinked-account-one",
    email: "prelinked-one@example.com",
  });
  const secondMovedLogin = await signIn(service, oauthClient, {
    code: "prelinked-account-two-moved",
    sub: "prelinked-account-two",
    email: "prelinked-two@example.com",
  });
  const firstContext = await service.authorizeAiRequest(
    request(firstMovedLogin.cookie),
    new MockResponse()
  );
  const secondContext = await service.authorizeAiRequest(
    request(secondMovedLogin.cookie),
    new MockResponse()
  );
  assert.equal(firstContext.sourceDeviceId, sourceDeviceId);
  assert.equal(secondContext.sourceDeviceId, sourceDeviceId);
  assert.notEqual(firstContext.deviceId, sourceDeviceId);
  assert.notEqual(secondContext.deviceId, sourceDeviceId);
  assert.notEqual(firstContext.deviceId, secondContext.deviceId);

  const firstReservation = await service.reserveAiBudget(firstContext, {
    model: "gpt-5.6-terra",
    inputTokens: 0,
    maxOutputTokens: 50,
    minOutputTokens: 0,
  });
  const secondReservation = await service.reserveAiBudget(secondContext, {
    model: "gpt-5.6-terra",
    inputTokens: 0,
    maxOutputTokens: 50,
    minOutputTokens: 0,
  });
  assert.equal(firstReservation.reservedNanoUsd, 600_000);
  assert.equal(secondReservation.maxOutputTokens, 33);
  assert.equal(secondReservation.reservedNanoUsd, 396_000);

  await service.markAiProviderStarted(firstContext);
  await service.recordAiUsage(firstContext, {
    requestId: "prelinked-metering-one",
    provider: "openai",
    responseId: "resp-prelinked-one",
    model: "gpt-5.6-terra",
    usage: { inputTokens: 0, outputTokens: 50 },
  });
  await service.markAiProviderStarted(secondContext);
  await service.recordAiUsage(secondContext, {
    requestId: "prelinked-metering-two",
    provider: "openai",
    responseId: "resp-prelinked-two",
    model: "gpt-5.6-terra",
    usage: { inputTokens: 0, outputTokens: 33 },
  });

  const sourceDevice = service.database
    .prepare("SELECT grant_nano_usd, spent_nano_usd FROM devices WHERE id = ?")
    .get(sourceDeviceId);
  assert.equal(sourceDevice.grant_nano_usd, 1_000_000);
  assert.equal(sourceDevice.spent_nano_usd, 996_000);
  assert.equal(
    service.database
      .prepare(
        `SELECT COUNT(*) AS count FROM usage_ledger
          WHERE source_device_id = ?`
      )
      .get(sourceDeviceId).count,
    2
  );

  const finalContext = await service.authorizeAiRequest(
    request(firstMovedLogin.cookie),
    new MockResponse()
  );
  await assert.rejects(
    service.reserveAiBudget(finalContext, {
      model: "gpt-5.6-terra",
      inputTokens: 0,
      maxOutputTokens: 1,
      minOutputTokens: 1,
    }),
    (error) =>
      error instanceof AiAccessError &&
      error.status === 429 &&
      error.code === "free_quota_insufficient"
  );
  await service.releaseAiRequest(finalContext, { providerCalled: false });
});

test("one Google account cannot get a second grant from a new device", async (t) => {
  const { service, oauthClient } = makeService({
    freeDeviceGrantCredits: "0.25",
  });
  t.after(() => service.close());

  const first = await signIn(service, oauthClient, {
    code: "same-account-first-device",
    sub: "same-google-account",
    email: "same@example.com",
  });
  const firstContext = await service.authorizeAiRequest(
    request(first.cookie),
    new MockResponse()
  );
  await service.reserveAiBudget(firstContext, {
    model: "gpt-5.6-terra",
    inputTokens: 100,
    maxOutputTokens: 0,
    minOutputTokens: 0,
  });
  await service.markAiProviderStarted(firstContext);
  await service.recordAiUsage(firstContext, {
    requestId: "account-budget-request",
    provider: "openai",
    responseId: "resp-account-budget",
    model: "gpt-5.6-terra",
    usage: { inputTokens: 100, cacheWriteTokens: 100 },
  });
  await service.releaseAiRequest(firstContext);

  const second = await signIn(service, oauthClient, {
    cookie: "",
    code: "same-account-second-device",
    sub: "same-google-account",
    email: "same@example.com",
  });
  assert.equal(
    service.database.prepare("SELECT COUNT(*) AS count FROM devices").get().count,
    2
  );
  await assert.rejects(
    service.authorizeAiRequest(request(second.cookie), new MockResponse()),
    (error) =>
      error instanceof AiAccessError && error.code === "free_quota_exhausted"
  );
});

test("installation secret alias restores an existing device", async (t) => {
  const { service } = makeService();
  t.after(() => service.close());
  const secret = "installation-secret-with-adequate-entropy";
  const firstResponse = new MockResponse();
  await service.beginGoogleLogin(
    request("", { [INSTALLATION_SECRET_HEADER]: secret }),
    firstResponse
  );
  const firstDeviceCookie = cookieValue(firstResponse, DEVICE_COOKIE);

  const restoredResponse = new MockResponse();
  await service.getPublicStatus(
    request("", { [INSTALLATION_SECRET_HEADER]: secret }),
    restoredResponse
  );
  assert.equal(cookieValue(restoredResponse, DEVICE_COOKIE), firstDeviceCookie);
  const alias = service.database
    .prepare("SELECT alias_hash FROM installation_aliases")
    .get();
  assert.notEqual(alias.alias_hash, secret);
});

test("read-only status and account polling cannot create installation aliases", async (t) => {
  let timestamp = 1_800_000_000_000;
  const { service, oauthClient } = makeService({ now: () => timestamp });
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {
    code: "read-only-alias", sub: "read-only-alias-account", email: "alias@example.com",
  });
  const count = table => service.database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
  assert.equal(count("installation_aliases"), 0);
  const baseline = await service.getPublicStatus(request(login.cookie), new MockResponse());
  for (let index = 0; index < 20; index++) {
    const headers = { [INSTALLATION_SECRET_HEADER]: `read-only-installation-secret-${index}-with-entropy` };
    const status = await service.getPublicStatus(request(login.cookie, headers), new MockResponse());
    assert.equal(status.authenticated, true);
    assert.equal(status.accountKey, baseline.accountKey);
    assert.equal(service.authenticateAccountRequest(request(login.cookie, headers), new MockResponse()).accountKey, baseline.accountKey);
  }
  assert.equal(count("installation_aliases"), 0);
  assert.equal(count("devices"), 1);

  const secret = "login-bound-installation-secret-with-entropy";
  await service.beginGoogleLogin(request(login.cookie, { [INSTALLATION_SECRET_HEADER]: secret }), new MockResponse());
  assert.equal(count("installation_aliases"), 1);
  assert.equal(count("devices"), 1);
  timestamp += 1000;
  const recoveryResponse = new MockResponse();
  const sessionOnlyCookie = `${SESSION_COOKIE}=${cookieValue(login.callbackResponse, SESSION_COOKIE)}`;
  const restored = await service.getPublicStatus(request(sessionOnlyCookie, { [INSTALLATION_SECRET_HEADER]: secret }), recoveryResponse);
  assert.equal(restored.authenticated, true);
  assert.equal(restored.accountKey, baseline.accountKey);
  assert.equal(cookieValue(recoveryResponse, DEVICE_COOKIE), cookieValue(login.callbackResponse, DEVICE_COOKIE));
  assert.equal(service.database.prepare("SELECT last_seen_at FROM installation_aliases").get().last_seen_at, timestamp);
  assert.equal(count("installation_aliases"), 1);
  const noSession = await service.getPublicStatus(request("", { [INSTALLATION_SECRET_HEADER]: secret }), new MockResponse());
  assert.equal(noSession.authenticated, false, "an installation alias must not replace the account session");
});

test("logout invalidates the opaque session and clears its cookie", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {
    code: "logout-code",
    sub: "logout-subject",
    email: "logout@example.com",
  });
  const context = await service.authorizeAiRequest(
    request(login.cookie),
    new MockResponse()
  );
  await service.releaseAiRequest(context);

  const response = new MockResponse();
  await service.logout(request(login.cookie), response);
  const deletionCookie = setCookies(response).find((cookie) =>
    cookie.startsWith(`${SESSION_COOKIE}=`)
  );
  assert.match(deletionCookie, /Max-Age=0/);
  assert.match(deletionCookie, /HttpOnly; Secure; SameSite=Lax/);
  assert.equal(
    service.database.prepare("SELECT COUNT(*) AS count FROM auth_sessions").get()
      .count,
    0
  );
  await assert.rejects(
    service.authorizeAiRequest(request(login.cookie), new MockResponse()),
    (error) => error instanceof AiAccessError && error.status === 401
  );
});

test("cost calculation uses exact nanoUSD arithmetic and token categories", () => {
  const result = calculateUsageCostNanoUsd({
    inputTokens: 1_200,
    cachedInputTokens: 800,
    cacheWriteTokens: 100,
    outputTokens: 55,
  }, MODEL_PRICES["gpt-5.6-terra"]);
  assert.equal(result.tier, "standard");
  assert.equal(
    result.costNanoUsd,
    300 * 2_000 + 800 * 200 + 100 * 2_500 + 55 * 12_000
  );
  assert.equal(result.costNanoUsd, 1_670_000);
  assert.equal(result.costNanoUsd / CREDIT_NANO_USD, 1.67);
});

test("effective quota fields remain arithmetically consistent across device and account history", async (t) => {
  const { service, oauthClient } = makeService({ freeDeviceGrantCredits: "1" });
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {
    code: "mixed-quota-history",
    sub: "mixed-quota-account",
    email: "mixed@example.com",
  });
  service.database.prepare("UPDATE devices SET spent_nano_usd = 700000").run();
  service.database
    .prepare(
      "UPDATE google_accounts SET grant_nano_usd = 500000, spent_nano_usd = 100000"
    )
    .run();
  const status = await service.getPublicStatus(
    request(login.cookie),
    new MockResponse()
  );
  const { granted, spent, reserved, remaining } = status.quota;
  assert.ok(Math.abs(granted - (spent + reserved + remaining)) < 1e-12);
  assert.equal(granted, 1);
  assert.equal(spent, 0.7);
  assert.equal(reserved, 0);
  assert.equal(remaining, 0.3);
  assert.equal(status.budget.deviceRemainingCredits, 0.3);
  assert.equal(status.budget.accountRemainingCredits, 0.4);
});

test("long-context pricing starts above 272000 input tokens", () => {
  const boundary = calculateUsageCostNanoUsd({
    inputTokens: LONG_CONTEXT_THRESHOLD,
    outputTokens: 1,
  }, MODEL_PRICES["gpt-5.6-terra"]);
  assert.equal(boundary.tier, "standard");
  assert.deepEqual(boundary.rates, {
    input: MODEL_PRICES["gpt-5.6-terra"].inputNanoUsdPerToken,
    cached: MODEL_PRICES["gpt-5.6-terra"].cachedInputNanoUsdPerToken,
    cacheWrite: MODEL_PRICES["gpt-5.6-terra"].cacheWriteNanoUsdPerToken,
    output: MODEL_PRICES["gpt-5.6-terra"].outputNanoUsdPerToken,
  });

  const above = calculateUsageCostNanoUsd({
    inputTokens: LONG_CONTEXT_THRESHOLD + 1,
    outputTokens: 1,
  }, MODEL_PRICES["gpt-5.6-terra"]);
  assert.equal(above.tier, "long_context");
  assert.equal(
    above.costNanoUsd,
    (LONG_CONTEXT_THRESHOLD + 1) * 4_000 + 18_000
  );
});

test("usage above its reservation fails closed for reconciliation", async (t) => {
  const { service, oauthClient } = makeService({
    freeDeviceGrantCredits: "0.01",
  });
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {
    code: "last-request",
    sub: "last-request-account",
    email: "last@example.com",
  });
  const context = await service.authorizeAiRequest(
    request(login.cookie),
    new MockResponse(),
    { requestId: "last-metered-request" }
  );
  await service.reserveAiBudget(context, {
    model: "gpt-5.6-terra",
    inputTokens: 1,
    maxOutputTokens: 0,
    minOutputTokens: 0,
  });
  await service.markAiProviderStarted(context);
  await assert.rejects(
    service.recordAiUsage(context, {
      requestId: "last-metered-request",
      provider: "openai",
      responseId: "resp-over-reservation",
      model: "gpt-5.6-terra",
      usage: { inputTokens: 2 },
    }),
    (error) =>
      error instanceof AiAccessError &&
      error.code === "usage_exceeds_reservation" &&
      error.actualNanoUsd === 4_000 &&
      error.reservedNanoUsd === 2_500
  );
  assert.equal(
    service.database.prepare("SELECT COUNT(*) AS count FROM usage_ledger").get()
      .count,
    0
  );
  const inflight = service.database
    .prepare(
      `SELECT request_id, state, reserved_nano_usd, actual_nano_usd
         FROM inflight_requests`
    )
    .get();
  assert.equal(inflight.state, "needs_reconciliation");
  assert.equal(inflight.request_id, "last-metered-request");
  assert.equal(inflight.reserved_nano_usd, 10_000);
  assert.equal(inflight.actual_nano_usd, 4_000);
  assert.equal(await service.releaseAiRequest(context, { providerCalled: true }), false);
});

test("reservations prevent one account from double-spending across two devices", async (t) => {
  const { service, oauthClient } = makeService({
    freeDeviceGrantCredits: "1",
    maxGlobalInFlight: 4,
  });
  t.after(() => service.close());
  const first = await signIn(service, oauthClient, {
    code: "reserve-account-device-one",
    sub: "shared-reservation-account",
    email: "shared@example.com",
  });
  const firstContext = await service.authorizeAiRequest(
    request(first.cookie),
    new MockResponse()
  );
  const firstReservation = await service.reserveAiBudget(firstContext, {
    model: "gpt-5.6-terra",
    inputTokens: 0,
    maxOutputTokens: 50,
    minOutputTokens: 0,
  });
  assert.equal(firstReservation.reservedNanoUsd, 600_000);

  const second = await signIn(service, oauthClient, {
    cookie: "",
    code: "reserve-account-device-two",
    sub: "shared-reservation-account",
    email: "shared@example.com",
  });
  const secondContext = await service.authorizeAiRequest(
    request(second.cookie),
    new MockResponse()
  );
  const secondReservation = await service.reserveAiBudget(secondContext, {
    model: "gpt-5.6-terra",
    inputTokens: 0,
    maxOutputTokens: 50,
    minOutputTokens: 0,
  });
  assert.equal(secondReservation.maxOutputTokens, 33);
  assert.equal(secondReservation.reservedNanoUsd, 396_000);
  assert.equal(secondReservation.quota.remaining, 0.004);
  const reserved = service.database
    .prepare(
      `SELECT SUM(reserved_nano_usd) AS total
         FROM inflight_requests WHERE state = 'reserved'`
    )
    .get();
  assert.equal(reserved.total, 996_000);
  await service.releaseAiRequest(firstContext, { providerCalled: false });
  await service.releaseAiRequest(secondContext, { providerCalled: false });
});

test("reservation dynamically caps output to the affordable token count", async (t) => {
  const { service, oauthClient } = makeService({ freeDeviceGrantCredits: "1" });
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {
    code: "dynamic-output-cap",
    sub: "dynamic-output-account",
    email: "dynamic@example.com",
  });
  const context = await service.authorizeAiRequest(
    request(login.cookie),
    new MockResponse()
  );
  const binding = await service.bindAiRequest(context, {
    requestId: "http-dynamic-output-cap",
  });
  assert.equal(binding.bound, true);
  assert.equal(context.requestId, "http-dynamic-output-cap");
  const reservation = await service.reserveAiBudget(context, {
    model: "gpt-5.6-terra",
    inputTokens: 100,
    maxOutputTokens: 100,
    minOutputTokens: 10,
  });
  assert.equal(reservation.maxOutputTokens, 62);
  assert.equal(reservation.requestId, "http-dynamic-output-cap");
  assert.equal(reservation.reservedNanoUsd, 994_000);
  assert.equal(reservation.quota.reserved, 0.994);
  assert.equal(reservation.quota.remaining, 0.006);
  assert.ok(
    Math.abs(
      reservation.quota.granted -
        (reservation.quota.spent +
          reservation.quota.reserved +
          reservation.quota.remaining)
    ) < 1e-12
  );
  await service.releaseAiRequest(context, { providerCalled: false });
});

test("extends a provider-started reservation for compiler repair and records aggregate usage", async (t) => {
  const { service, oauthClient } = makeService({
    freeDeviceGrantCredits: "20",
  });
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {
    code: "compiler-repair-budget",
    sub: "compiler-repair-account",
    email: "repair@example.com",
  });
  const context = await service.authorizeAiRequest(
    request(login.cookie),
    new MockResponse(),
    { requestId: "compiler-repair-request" }
  );
  await service.reserveAiBudget(context, {
    model: "gpt-5.6-terra",
    inputTokens: 100,
    maxOutputTokens: 100,
    minOutputTokens: 10,
  });
  await service.markAiProviderStarted(context);

  const extension = await service.extendAiBudgetReservation(context, {
    model: "gpt-5.6-terra-2026-08-01",
    additionalInputTokens: 50,
    additionalMaxOutputTokens: 200,
    minAdditionalOutputTokens: 100,
  });
  assert.equal(extension.additionalMaxOutputTokens, 200);
  assert.equal(extension.cumulativeInputTokens, 150);
  assert.equal(extension.cumulativeMaxOutputTokens, 300);
  const inflight = service.database
    .prepare(
      `SELECT state, reservation_input_tokens,
              reservation_max_output_tokens, reserved_nano_usd
         FROM inflight_requests WHERE reservation_id = ?`
    )
    .get(context.reservationId);
  assert.equal(inflight.state, "provider_started");
  assert.equal(inflight.reservation_input_tokens, 150);
  assert.equal(inflight.reservation_max_output_tokens, 300);
  assert.equal(inflight.reserved_nano_usd, extension.reservedNanoUsd);

  const recorded = await service.recordAiUsage(context, {
    requestId: "compiler-repair-request",
    provider: "openai",
    responseId: "resp-compiler-repair",
    model: "gpt-5.6-terra-2026-08-01",
    usage: {
      inputTokens: 150,
      outputTokens: 250,
      totalTokens: 400,
    },
  });
  assert.equal(recorded.recorded, true);
  assert.equal(
    service.database
      .prepare("SELECT COUNT(*) AS count FROM inflight_requests")
      .get().count,
    0
  );
});

test("charges compiler-repair provider responses at their individual context tiers", async (t) => {
  const { service, oauthClient } = makeService({
    freeDeviceGrantCredits: "2000",
  });
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {
    code: "composite-provider-usage",
    sub: "composite-provider-account",
    email: "composite@example.com",
  });
  const context = await service.authorizeAiRequest(
    request(login.cookie),
    new MockResponse(),
    { requestId: "composite-provider-request" }
  );
  await service.reserveAiBudget(context, {
    model: "gpt-5.6-terra",
    inputTokens: 150_000,
    maxOutputTokens: 0,
    minOutputTokens: 0,
  });
  await service.markAiProviderStarted(context);
  await service.extendAiBudgetReservation(context, {
    model: "gpt-5.6-terra",
    additionalInputTokens: 150_000,
    additionalMaxOutputTokens: 0,
    minAdditionalOutputTokens: 0,
  });

  const result = await service.recordAiUsage(context, {
    requestId: "composite-provider-request",
    responses: [
      {
        provider: "openai",
        responseId: "resp-composite-one",
        model: "gpt-5.6-terra-2026-08-01",
        usage: { inputTokens: 150_000, outputTokens: 0 },
      },
      {
        provider: "openai",
        responseId: "resp-composite-two",
        model: "gpt-5.6-terra-2026-08-01",
        usage: { inputTokens: 150_000, outputTokens: 0 },
      },
    ],
  });
  assert.equal(result.tier, "long_context");
  assert.equal(result.costNanoUsd, 600_000_000);
  const ledger = service.database
    .prepare(
      `SELECT provider_response_id, tier, input_tokens, cost_nano_usd
         FROM usage_ledger WHERE request_id = ?`
    )
    .get("composite-provider-request");
  assert.equal(
    ledger.provider_response_id,
    "bundle:18:resp-composite-one18:resp-composite-two"
  );
  assert.equal(ledger.tier, "long_context");
  assert.equal(ledger.input_tokens, 300_000);
  assert.equal(ledger.cost_nano_usd, 600_000_000);
});

test("confirmed cached usage replaces the maximum hold before the next AI step at 380 credits", async (t) => {
  const { service, oauthClient } = makeService({ freeDeviceGrantCredits: "380" });
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {
    code: "confirmed-cache", sub: "confirmed-cache", email: "cache@example.com",
  });
  const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse(), {requestId: "confirmed-cache"});
  const reserved = await service.reserveAiBudget(context, {
    model: "gpt-5.6-terra", inputTokens: 40_000, maxOutputTokens: 24_000,
  });
  assert.equal(reserved.reservedNanoUsd, 379_996_000);
  await service.markAiProviderStarted(context);
  const first = { responseId: "resp-confirmed-cache-1", usage: {
    inputTokens: 36_024, cachedInputTokens: 36_023, cacheWriteTokens: 1, outputTokens: 305,
  }};
  assert.equal(calculateUsageCostNanoUsd(first.usage, MODEL_PRICES["gpt-5.6-terra"]).costNanoUsd, 10_867_100);
  const next = await service.extendAiBudgetReservation(context, {
    model: "gpt-5.6-terra", additionalInputTokens: 42_000,
    additionalMaxOutputTokens: 24_000, completedMetering: providerMetering([first]),
  });
  assert.equal(next.additionalMaxOutputTokens, 22_011);
  assert.equal(next.reservedNanoUsd, 10_867_100 + 105_000_000 + 22_011 * 12_000);
  assert.equal(next.cumulativeInputTokens, 78_024);
  assert.equal(next.cumulativeMaxOutputTokens, 22_316);
  assert.equal(next.quota.spent, 0, "Known usage remains reserved until final settlement");
  const settled = await service.recordAiUsage(context, {
    requestId: "confirmed-cache", ...providerMetering([first, {
      responseId: "resp-confirmed-cache-2",
      usage: {inputTokens: 42_000, cachedInputTokens: 40_000, outputTokens: 100},
    }]),
  });
  assert.equal(settled.costNanoUsd, 24_067_100);
  assert.equal(settled.quota.reserved, 0);
  assert.equal(settled.quota.remaining, 355.9329);
});

test("known standard usage settles after an explicitly rejected reserved long-context next call", async (t) => {
  const { service, oauthClient } = makeService({freeDeviceGrantCredits: "2000"});
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {
    code: "rejected-long-next", sub: "rejected-long-next", email: "rejected@example.com",
  });
  const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse(), {requestId: "rejected-long-next"});
  await service.reserveAiBudget(context, {model: "gpt-5.6-terra", inputTokens: 100, maxOutputTokens: 100, minOutputTokens: 0});
  await service.markAiProviderStarted(context);
  const completed = providerMetering([{responseId: "resp-standard-before-rejection", usage: {inputTokens: 100, outputTokens: 10}}]);
  const next = await service.extendAiBudgetReservation(context, {
    model: "gpt-5.6-terra", additionalInputTokens: 300_000,
    additionalMaxOutputTokens: 100, minAdditionalOutputTokens: 0,
    completedMetering: completed,
  });
  assert.equal(next.tier, "long_context");
  assert.equal(next.reservedCredits, 1502.12);
  // An explicit non-billable rejection contributes no new usage. The server
  // settles the already confirmed first response, then releases the request.
  const recorded = await service.recordAiUsage(context, {requestId: "rejected-long-next", ...completed});
  assert.equal(recorded.tier, "standard");
  assert.equal(recorded.costNanoUsd, 320_000);
  assert.equal(recorded.quota.spent, 0.32);
  assert.equal(recorded.quota.reserved, 0);
  assert.equal(recorded.quota.remaining, 1999.68);
  await service.releaseAiRequest(context, {providerCalled: true, usageRecorded: true});
  assert.equal(service.database.prepare("SELECT COUNT(*) AS count FROM inflight_requests").get().count, 0);
  const duplicate = await service.recordAiUsage(context, {requestId: "rejected-long-next", ...completed});
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.costNanoUsd, 320_000);
});

test("failed budget extension keeps the hold and does not consume its completed-usage checkpoint", async (t) => {
  const { service, oauthClient } = makeService({ freeDeviceGrantCredits: "1" });
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {code: "checkpoint-low", sub: "checkpoint-low", email: "low@example.com"});
  const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse());
  await service.reserveAiBudget(context, {model: "gpt-5.6-terra", inputTokens: 100, maxOutputTokens: 100, minOutputTokens: 10});
  await service.markAiProviderStarted(context);
  const completedMetering = providerMetering([{responseId: "resp-checkpoint-low-1", usage: {inputTokens: 100, outputTokens: 10}}]);
  const stored = () => service.database.prepare("SELECT * FROM inflight_requests WHERE reservation_id = ?").get(context.reservationId);
  const original = stored();
  await assert.rejects(service.extendAiBudgetReservation(context, {
    model: "gpt-5.6-terra", additionalInputTokens: 300, additionalMaxOutputTokens: 100,
    minAdditionalOutputTokens: 10, completedMetering,
  }), error => error.code === "free_quota_insufficient" && /next AI step/.test(error.message));
  assert.deepEqual(stored(), original);
  assert.equal(context.reservedNanoUsd, 994_000);
  const next = await service.extendAiBudgetReservation(context, {
    model: "gpt-5.6-terra", additionalInputTokens: 50, additionalMaxOutputTokens: 100,
    minAdditionalOutputTokens: 10, completedMetering,
  });
  assert.equal(next.reservedNanoUsd, 997_000);
  assert.equal(next.cumulativeMaxOutputTokens, 56);
});

test("completed-usage checkpoints require a strictly growing unchanged response prefix", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {code: "checkpoint-prefix", sub: "checkpoint-prefix", email: "prefix@example.com"});
  const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse());
  await service.reserveAiBudget(context, {model: "gpt-5.6-terra", inputTokens: 100, maxOutputTokens: 100, minOutputTokens: 0});
  await service.markAiProviderStarted(context);
  const first = {responseId: "resp-prefix-1", usage: {inputTokens: 80, cachedInputTokens: 20, outputTokens: 10}};
  const second = {responseId: "resp-prefix-2", usage: {inputTokens: 50, outputTokens: 10}};
  const extension = completedMetering => service.extendAiBudgetReservation(context, {
    model: "gpt-5.6-terra", additionalInputTokens: 100, additionalMaxOutputTokens: 100,
    minAdditionalOutputTokens: 0, completedMetering,
  });
  await extension(providerMetering([first]));
  const beforeReplay = service.database.prepare("SELECT * FROM inflight_requests").get();
  for (const responses of [
    [first],
    [second],
    [{...first, usage: {...first.usage, outputTokens: 9}}, second],
    [second, first],
  ]) {
    await assert.rejects(extension(providerMetering(responses)), error => error.code === "completed_usage_checkpoint_conflict");
    assert.deepEqual(service.database.prepare("SELECT * FROM inflight_requests").get(), beforeReplay);
  }
  const next = await extension(providerMetering([first, second]));
  assert.equal(next.cumulativeInputTokens, 230);
  assert.equal(next.cumulativeMaxOutputTokens, 120);
  await assert.rejects(extension(providerMetering([first])), error => error.code === "completed_usage_checkpoint_conflict");
});

test("interrupted provider usage stays measurable after restart, without settling an unknown response", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "uartdebug-provider-receipts-"));
  const databasePath = path.join(directory, "usage.sqlite");
  const initial = makeService({ databasePath });
  let service = initial.service;
  t.after(() => { service.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const login = await signIn(service, initial.oauthClient, { code: "receipts", sub: "receipts", email: "receipts@example.com" });
  const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse(), {requestId: "incomplete-receipts"});
  const quote = {model: "gpt-5.6-terra", inputTokens: 1200, maxOutputTokens: 500, minOutputTokens: 0};
  await service.reserveAiBudget(context, quote);
  await service.markAiProviderStarted(context);
  const first = {responseId: "receipt-one", usage: {inputTokens: 500, cachedInputTokens: 300, cacheWriteTokens: 100, outputTokens: 40}};
  const second = {responseId: "receipt-two", usage: {inputTokens: 200, cachedInputTokens: 150, outputTokens: 15}};
  const one = providerMetering([first]), both = providerMetering([first, second]);
  const extension = metering => service.extendAiBudgetReservation(context, {model: quote.model,
    additionalInputTokens: 900, additionalMaxOutputTokens: 200, minAdditionalOutputTokens: 0, completedMetering: metering});
  await service.checkpointAiUsage(context, one);
  await service.checkpointAiUsage(context, one);
  await extension(one);
  service.close();
  service = makeService({databasePath}).service;
  await assert.rejects(extension(one), {code: "completed_usage_checkpoint_conflict"});
  await service.checkpointAiUsage(context, both);
  await assert.rejects(service.checkpointAiUsage(context, one), {code: "completed_usage_checkpoint_conflict"});
  await assert.rejects(service.checkpointAiUsage(context, providerMetering([second, first])), {code: "completed_usage_checkpoint_conflict"});
  const third = await extension(both);
  await service.releaseAiRequest(context, {providerCalled: true, usageRecorded: false});
  service.close();
  service = makeService({databasePath}).service;
  const measured = service.database.prepare("SELECT * FROM ai_request_usage WHERE request_id=?").get(context.requestId);
  const cost = [first, second].reduce((sum, item) => sum + calculateUsageCostNanoUsd(item.usage, MODEL_PRICES[quote.model]).costNanoUsd, 0);
  assert.equal(measured.receipt_count, 2);
  assert.equal(measured.state, "needs_reconciliation");
  assert.equal(measured.input_tokens, 700);
  assert.equal(measured.cached_input_tokens, 450);
  assert.equal(measured.cache_write_tokens, 100);
  assert.equal(measured.output_tokens, 55);
  assert.equal(measured.confirmed_cost_nano_usd, cost);
  assert.equal(measured.remaining_hold_nano_usd, third.reservedNanoUsd - cost);
  assert.equal(service.database.prepare("SELECT count(*) AS n FROM usage_ledger").get().n, 0);
  assert.equal(service.database.prepare("SELECT spent_nano_usd FROM google_accounts").get().spent_nano_usd, 0);
});

test("a receipt belongs to one request and successful settlement counts its usage once", async (t) => {
  const {service, oauthClient} = makeService();
  t.after(() => service.close());
  const contexts = [];
  for (const id of ["owner", "other"]) {
    const login = await signIn(service, oauthClient, {code: id, sub: id, email: id + "@example.com"});
    const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse(), {requestId: id});
    await service.reserveAiBudget(context, {model: "gpt-5.6-terra", inputTokens: 500, maxOutputTokens: 100, minOutputTokens: 0});
    await service.markAiProviderStarted(context);
    contexts.push(context);
  }
  const one = {responseId: "shared-provider-receipt", usage: {inputTokens: 80, outputTokens: 10}};
  const two = {responseId: "later-provider-receipt", usage: {inputTokens: 130, outputTokens: 15}};
  const full = providerMetering([one, two]);
  await service.checkpointAiUsage(contexts[0], full);
  await assert.rejects(service.checkpointAiUsage(contexts[1], providerMetering([{...one, responseId: "not-saved"}, two])), {code: "completed_usage_checkpoint_conflict"});
  await assert.rejects(service.recordAiUsage(contexts[0], {requestId: "owner", ...providerMetering([one])}), {code: "completed_usage_checkpoint_conflict"});
  const recorded = await service.recordAiUsage(contexts[0], {requestId: "owner", ...full});
  const duplicate = await service.recordAiUsage(contexts[0], {requestId: "owner", ...full});
  assert.equal(duplicate.duplicate, true);
  const altered = providerMetering([{...one, usage: {...one.usage, inputTokens: 81}}, {...two, usage: {...two.usage, inputTokens: 129}}]);
  await assert.rejects(service.recordAiUsage(contexts[0], {requestId: "owner", ...altered}), {code: "completed_usage_checkpoint_conflict"});
  const totals = service.database.prepare("SELECT * FROM ai_request_usage ORDER BY request_id").all();
  assert.equal(totals.length, 2);
  assert.equal(totals[0].confirmed_cost_nano_usd, null);
  assert.equal(totals[0].receipt_count, 0, "the conflicting batch rolled back the preceding insert");
  assert.equal(totals[1].confirmed_cost_nano_usd, recorded.costNanoUsd);
  assert.equal(totals[1].state, "settled");
  assert.equal(totals[1].receipt_count, 2);
  assert.equal(totals[1].remaining_hold_nano_usd, 0);

  // Legacy imports can contain the same request ID in the two independent
  // tables for different accounts. Each owner must see only its actual usage.
  service.database.prepare("UPDATE inflight_requests SET request_id=? WHERE reservation_id=?")
    .run("owner", contexts[1].reservationId);
  const perOwner = service.database.prepare("SELECT * FROM ai_request_usage WHERE request_id=? AND account_hash=?");
  assert.equal(perOwner.get("owner", contexts[1].accountHash).confirmed_cost_nano_usd, null);
  assert.equal(perOwner.get("owner", contexts[0].accountHash).reservation_state, null);
  await service.checkpointAiUsage(contexts[1], providerMetering([{responseId: "other-owner-receipt", usage: {inputTokens: 3, outputTokens: 2}}]));
  assert.equal(perOwner.get("owner", contexts[1].accountHash).input_tokens, 3);
  assert.equal(perOwner.get("owner", contexts[1].accountHash).receipt_count, 1);
  assert.equal(perOwner.get("owner", contexts[0].accountHash).receipt_count, 2);
});

test("unconfirmed, inconsistent or over-reservation completed usage cannot release a hold", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {code: "checkpoint-invalid", sub: "checkpoint-invalid", email: "invalid@example.com"});
  const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse());
  await service.reserveAiBudget(context, {model: "gpt-5.6-terra", inputTokens: 100, maxOutputTokens: 100, minOutputTokens: 0});
  await service.markAiProviderStarted(context);
  const first = {responseId: "resp-invalid-1", usage: {inputTokens: 50, outputTokens: 10}};
  const second = {responseId: "resp-invalid-2", usage: {inputTokens: 50, outputTokens: 10}};
  const valid = providerMetering([first]);
  const aggregate = providerMetering([first, second]);
  const original = service.database.prepare("SELECT * FROM inflight_requests").get();
  for (const [completedMetering, code] of [
    [null, "completed_usage_invalid"],
    [{...valid, usage: {}}, "completed_usage_invalid"],
    [{...valid, responseId: ""}, "completed_usage_invalid"],
    [{...valid, model: "other-model"}, "reserved_model_mismatch"],
    [providerMetering([{...first, usage: {inputTokens: 101, outputTokens: 1}}]), "completed_usage_exceeds_reservation"],
    [providerMetering([{...first, usage: {inputTokens: 1, outputTokens: 101}}]), "completed_usage_exceeds_reservation"],
    [{...aggregate, usage: valid.usage}, "completed_usage_invalid"],
    [{...aggregate, provider: "other-provider"}, "completed_usage_invalid"],
    [{...aggregate, responseId: first.responseId}, "completed_usage_invalid"],
    [providerMetering([first, first]), "usage_counts_invalid"],
    [providerMetering([first, {...second, provider: "other-provider"}]), "usage_counts_invalid"],
  ]) {
    await assert.rejects(service.extendAiBudgetReservation(context, {
      model: "gpt-5.6-terra", additionalInputTokens: 100, additionalMaxOutputTokens: 100,
      minAdditionalOutputTokens: 0, completedMetering,
    }), error => error.code === code);
    assert.deepEqual(service.database.prepare("SELECT * FROM inflight_requests").get(), original);
  }
  // A failed checkpoint leaves normal final reconciliation in charge of an overrun.
  await assert.rejects(service.recordAiUsage(context, {
    requestId: "overrun-after-checkpoint", ...providerMetering([{...first, usage: {inputTokens: 101, outputTokens: 1}}]),
  }), error => error.code === "usage_exceeds_reservation");
  assert.equal(service.database.prepare("SELECT state FROM inflight_requests").get().state, "needs_reconciliation");
});

test("a failed reservation commit does not advance the completed response checkpoint", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {code: "checkpoint-rollback", sub: "checkpoint-rollback", email: "rollback@example.com"});
  const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse());
  await service.reserveAiBudget(context, {model: "gpt-5.6-terra", inputTokens: 100, maxOutputTokens: 100, minOutputTokens: 0});
  await service.markAiProviderStarted(context);
  const args = {model: "gpt-5.6-terra", additionalInputTokens: 100, additionalMaxOutputTokens: 100,
    minAdditionalOutputTokens: 0, completedMetering: providerMetering([{responseId: "resp-rollback-1", usage: {inputTokens: 50, outputTokens: 10}}])};
  service.database.exec("CREATE TRIGGER reject_budget_update BEFORE UPDATE ON inflight_requests BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END;");
  await assert.rejects(service.extendAiBudgetReservation(context, args), /simulated write failure/);
  service.database.exec("DROP TRIGGER reject_budget_update;");
  const next = await service.extendAiBudgetReservation(context, args);
  assert.equal(next.cumulativeInputTokens, 150);
  assert.equal(next.cumulativeMaxOutputTokens, 110);
});

test("completed usage preserves concurrent holds across current-device, source-device and account budgets", async (t) => {
  for (const scope of ["device", "source", "account"]) {
    await t.test(scope, async () => {
      const { service, oauthClient } = makeService({freeDeviceGrantCredits: "1"});
      try {
        const sourceLogin = await signIn(service, oauthClient, {code: `source-${scope}`, sub: `shared-${scope}`, email: "shared@example.com"});
        const movedLogin = await signIn(service, oauthClient, {code: `moved-${scope}`, sub: `shared-${scope}`, email: "shared@example.com"});
        const first = await service.authorizeAiRequest(request(movedLogin.cookie), new MockResponse());
        const other = await service.authorizeAiRequest(request(sourceLogin.cookie), new MockResponse());
        assert.notEqual(first.deviceId, first.sourceDeviceId);
        await service.reserveAiBudget(first, {model: "gpt-5.6-terra", inputTokens: 0, maxOutputTokens: 50, minOutputTokens: 0});
        await service.reserveAiBudget(other, {model: "gpt-5.6-terra", inputTokens: 0, maxOutputTokens: 33, minOutputTokens: 0});
        await service.markAiProviderStarted(first);
        // Existing holds now exceed the limiting grant. A clamped remaining +
        // this request's hold would incorrectly erase the shared deficit.
        if (scope === "account") service.database.prepare("UPDATE google_accounts SET grant_nano_usd = 700000 WHERE account_hash = ?").run(first.accountHash);
        else service.database.prepare("UPDATE devices SET grant_nano_usd = ? WHERE id = ?").run(scope === "device" ? 200_000 : 700_000, scope === "device" ? first.deviceId : first.sourceDeviceId);
        const next = await service.extendAiBudgetReservation(first, {
          model: "gpt-5.6-terra", additionalInputTokens: 0, additionalMaxOutputTokens: 100,
          minAdditionalOutputTokens: 1, completedMetering: providerMetering([{responseId: `resp-shared-${scope}`, usage: {inputTokens: 0, outputTokens: 10}}]),
        });
        assert.equal(next.additionalMaxOutputTokens, scope === "device" ? 6 : 15);
        assert.equal(next.reservedNanoUsd, scope === "device" ? 192_000 : 300_000);
        assert.equal(service.database.prepare("SELECT reserved_nano_usd FROM inflight_requests WHERE reservation_id = ?").get(other.reservationId).reserved_nano_usd, 396_000);
        const budget = service._readBudget(first.deviceId, first.accountHash);
        for (const key of ["device", "source", "account"]) {
          assert.ok(budget[`${key}_spent_nano_usd`] + budget[`${key}_reserved_nano_usd`] <= budget[`${key}_grant_nano_usd`]);
        }
      } finally { service.close(); }
    });
  }
});

test("short, legacy and maximum provider histories settle with stable ordered identities", async (t) => {
  assert.equal(MAX_PROVIDER_RESPONSES, 29);
  for (const count of [4, 13, MAX_PROVIDER_RESPONSES]) {
    await t.test(`${count} responses`, async () => {
      const {service, oauthClient} = makeService({freeDeviceGrantCredits: "100"});
      try {
        const login = await signIn(service, oauthClient, {code: `long-bundle-${count}`, sub: `long-bundle-${count}`, email: "bundle@example.com"});
        const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse(), {requestId: `long-bundle-${count}`});
        await service.reserveAiBudget(context, {model: "gpt-5.6-terra", inputTokens: count * 100, maxOutputTokens: count * 10, minOutputTokens: 0});
        await service.markAiProviderStarted(context);
        const responses = Array.from({length: count}, (_, index) => ({responseId: `resp_${String(index).padStart(3, "0")}_${"a".repeat(50)}`, usage: {inputTokens: 50, cachedInputTokens: 20, outputTokens: 5}}));
        const args = {requestId: `long-bundle-${count}`, ...providerMetering(responses)};
        const result = await service.recordAiUsage(context, args);
        assert.equal(result.costNanoUsd, count * 124_000);
        const ordered = responses.map(item => `${item.responseId.length}:${item.responseId}`).join("");
        const expectedId = `bundle:sha256:${crypto.createHash("sha256").update(ordered).digest("hex")}`;
        assert.equal(service.database.prepare("SELECT provider_response_id FROM usage_ledger").get().provider_response_id, expectedId);
        const duplicate = await service.recordAiUsage(context, args);
        assert.equal(duplicate.duplicate, true);
        assert.equal(service.database.prepare("SELECT COUNT(*) AS count FROM usage_ledger").get().count, 1);
      } finally { service.close(); }
    });
  }
});

test("composite metering rejects excessive, mixed or duplicated histories before settlement", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {code: "bundle-invalid", sub: "bundle-invalid", email: "bundle@example.com"});
  const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse());
  await service.reserveAiBudget(context, {model: "gpt-5.6-terra", inputTokens: 1000, maxOutputTokens: 100, minOutputTokens: 0});
  await service.markAiProviderStarted(context);
  const first = {provider: "openai", model: "gpt-5.6-terra", responseId: "resp-composite-1", usage: {inputTokens: 1, outputTokens: 1}};
  for (const responses of [
    Array.from({length: MAX_PROVIDER_RESPONSES + 1}, (_, index) => ({...first, responseId: `resp-limit-${index}`})),
    [first, {...first}],
    [first, {...first, responseId: "resp-composite-2", provider: "different"}],
    [first, {...first, responseId: "resp-composite-2", model: "different-model"}],
  ]) {
    await assert.rejects(service.recordAiUsage(context, {requestId: "bundle-invalid", responses}), error => error.code === "usage_counts_invalid");
    assert.equal(service.database.prepare("SELECT COUNT(*) AS count FROM usage_ledger").get().count, 0);
    assert.equal(service.database.prepare("SELECT state FROM inflight_requests").get().state, "provider_started");
  }
});

test("reservation denies a request whose input and minimum output do not fit", async (t) => {
  const { service, oauthClient } = makeService({
    freeDeviceGrantCredits: "0.3",
  });
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {
    code: "insufficient-reservation",
    sub: "insufficient-account",
    email: "insufficient@example.com",
  });
  const context = await service.authorizeAiRequest(
    request(login.cookie),
    new MockResponse()
  );
  await assert.rejects(
    service.reserveAiBudget(context, {
      model: "gpt-5.6-terra",
      inputTokens: 100,
      maxOutputTokens: 100,
      minOutputTokens: 10,
    }),
    (error) =>
      error instanceof AiAccessError &&
      error.status === 429 &&
      error.code === "free_quota_insufficient"
  );
  assert.equal(
    service.database
      .prepare("SELECT state FROM inflight_requests WHERE reservation_id = ?")
      .get(context.reservationId).state,
    "authorized"
  );
  assert.equal(await service.releaseAiRequest(context, { providerCalled: false }), true);
});

test("actual usage reconciles a reservation and provider response is idempotent", async (t) => {
  const { service, oauthClient } = makeService({ freeDeviceGrantCredits: "2" });
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {
    code: "successful-reconciliation",
    sub: "successful-reconciliation-account",
    email: "metering@example.com",
  });
  const context = await service.authorizeAiRequest(
    request(login.cookie),
    new MockResponse()
  );
  const reservation = await service.reserveAiBudget(context, {
    model: "gpt-5.6-terra",
    inputTokens: 100,
    maxOutputTokens: 20,
    minOutputTokens: 10,
  });
  assert.equal(reservation.reservedNanoUsd, 490_000);
  await service.markAiProviderStarted(context);
  const recorded = await service.recordAiUsage(context, {
    requestId: "metering-request-one",
    provider: "openai",
    responseId: "resp-provider-idempotent",
    model: "gpt-5.6-terra-2026-08-01",
    usage: {
      inputTokens: 100,
      outputTokens: 10,
      reasoningTokens: 3,
      totalTokens: 110,
    },
  });
  assert.equal(recorded.recorded, true);
  assert.equal(recorded.costNanoUsd, 320_000);
  assert.equal(recorded.quota.reserved, 0);
  assert.equal(recorded.quota.remaining, 1.68);
  assert.equal(
    service.database.prepare("SELECT COUNT(*) AS count FROM inflight_requests").get()
      .count,
    0
  );
  const ledger = service.database
    .prepare(
      `SELECT provider, provider_response_id, reasoning_tokens, total_tokens,
              cost_nano_usd
         FROM usage_ledger`
    )
    .get();
  assert.equal(ledger.provider, "openai");
  assert.equal(ledger.provider_response_id, "resp-provider-idempotent");
  assert.equal(ledger.reasoning_tokens, 3);
  assert.equal(ledger.total_tokens, 110);
  assert.equal(ledger.cost_nano_usd, 320_000);

  const duplicate = await service.recordAiUsage(context, {
    requestId: "metering-request-retry",
    provider: "openai",
    responseId: "resp-provider-idempotent",
    model: "gpt-5.6-terra",
    usage: {
      inputTokens: 100,
      outputTokens: 10,
      reasoningTokens: 3,
      totalTokens: 110,
    },
  });
  assert.equal(duplicate.recorded, false);
  assert.equal(duplicate.duplicate, true);
  assert.equal(
    service.database.prepare("SELECT COUNT(*) AS count FROM usage_ledger").get()
      .count,
    1
  );
  await assert.rejects(
    service.recordAiUsage(context, {
      requestId: "metering-request-conflict",
      provider: "openai",
      responseId: "resp-provider-idempotent",
      model: "gpt-5.6-terra",
      usage: {
        inputTokens: 100,
        outputTokens: 11,
        reasoningTokens: 3,
        totalTokens: 111,
      },
    }),
    (error) =>
      error instanceof AiAccessError && error.code === "usage_request_conflict"
  );
});

test("provider-started failure keeps its reservation for reconciliation", async (t) => {
  const { service, oauthClient } = makeService({ freeDeviceGrantCredits: "1" });
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {
    code: "provider-failure",
    sub: "provider-failure-account",
    email: "failure@example.com",
  });
  const context = await service.authorizeAiRequest(
    request(login.cookie),
    new MockResponse()
  );
  await service.reserveAiBudget(context, {
    model: "gpt-5.6-terra",
    inputTokens: 0,
    maxOutputTokens: 10,
    minOutputTokens: 0,
  });
  await service.markAiProviderStarted(context);
  await assert.rejects(
    service.reserveAiBudget(context, {
      model: "gpt-5.6-terra",
      inputTokens: 0,
      maxOutputTokens: 10,
      minOutputTokens: 0,
    }),
    (error) =>
      error instanceof AiAccessError &&
      error.status === 409 &&
      error.code === "budget_reservation_state_conflict"
  );
  assert.equal(
    await service.releaseAiRequest(context, { providerCalled: true }),
    false
  );
  const inflight = service.database
    .prepare("SELECT state, reserved_nano_usd FROM inflight_requests")
    .get();
  assert.equal(inflight.state, "needs_reconciliation");
  assert.equal(inflight.reserved_nano_usd, 120_000);
  const nextContext = await service.authorizeAiRequest(
    request(login.cookie),
    new MockResponse()
  );
  assert.equal(nextContext.mode, "google");
  await service.releaseAiRequest(nextContext, { providerCalled: false });
});

test("an explicitly rejected provider request releases its reservation", async (t) => {
  const { service, oauthClient } = makeService({ freeDeviceGrantCredits: "1" });
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {
    code: "provider-rejected",
    sub: "provider-rejected-account",
    email: "rejected@example.com",
  });
  const context = await service.authorizeAiRequest(
    request(login.cookie),
    new MockResponse()
  );
  await service.reserveAiBudget(context, {
    model: "gpt-5.6-terra",
    inputTokens: 0,
    maxOutputTokens: 10,
    minOutputTokens: 0,
  });
  await service.markAiProviderStarted(context);
  assert.equal(
    await service.releaseAiRequest(context, {
      providerCalled: true,
      providerRejected: true,
    }),
    true
  );
  assert.equal(
    service.database.prepare("SELECT COUNT(*) AS count FROM inflight_requests").get()
      .count,
    0
  );
});

test("a live provider lease spans the real stream deadline and renews only for actual steps", async (t) => {
  let now = 1_800_000_000_000;
  const {service, oauthClient} = makeService({now: () => now, reservationTtlMs: 10_000});
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {code: "lease", sub: "lease", email: "lease@example.com"});
  const other = await signIn(service, oauthClient, {code: "other-lease", sub: "other-lease", email: "other@example.com"});
  const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse());
  const row = () => service.database.prepare("SELECT state, expires_at FROM inflight_requests WHERE reservation_id=?").get(context.reservationId);
  const sweep = async () => {
    const second = await service.authorizeAiRequest(request(other.cookie), new MockResponse());
    await service.releaseAiRequest(second);
  };
  const first = providerMetering([{responseId: "lease-first", usage: {inputTokens: 100, outputTokens: 10}}]);
  const quote = {model: first.model, inputTokens: 100, maxOutputTokens: 50, minOutputTokens: 0};
  await service.reserveAiBudget(context, quote);
  await service.markAiProviderStarted(context, {timeoutMs: 300_000, streaming: true});
  const firstExpiry = row().expires_at;
  assert.equal(firstExpiry, now + 630_000, "the 10 minute stream deadline includes time to record the receipt");
  now += 330_000;
  await sweep();
  assert.equal(row().state, "provider_started");
  await service.markAiProviderStarted(context, {timeoutMs: 300_000, streaming: true});
  assert.equal(row().expires_at, firstExpiry, "identical start cannot renew an abandoned step");
  await service.checkpointAiUsage(context, first);
  const firstReceiptExpiry = row().expires_at;
  assert.equal(firstReceiptExpiry, now + 630_000);
  now += 100_000;
  await service.checkpointAiUsage(context, first);
  assert.equal(row().expires_at, firstReceiptExpiry, "duplicate receipt cannot renew the lease");
  await service.extendAiBudgetReservation(context, {model: first.model, additionalInputTokens: 100,
    additionalMaxOutputTokens: 100, minAdditionalOutputTokens: 0, completedMetering: first});
  await service.markAiProviderStarted(context, {timeoutMs: 300_000, streaming: true});
  assert.equal(row().expires_at, now + 630_000);
  now += 630_001;
  await sweep();
  assert.equal(row().state, "needs_reconciliation");
  await assert.rejects(service.markAiProviderStarted(context, {timeoutMs: 300_000}), {code: "budget_not_reserved"});
  await service.checkpointAiUsage(context, first);
  assert.equal(row().state, "needs_reconciliation");
});

test("expired provider-started work stops consuming the global concurrency slot", async (t) => {
  let now = 1_800_000_000_000;
  const { service, oauthClient } = makeService({
    now: () => now,
    freeDeviceGrantCredits: "1",
    maxGlobalInFlight: 1,
    reservationTtlMs: 10_000,
  });
  t.after(() => service.close());
  const first = await signIn(service, oauthClient, {
    code: "stale-provider-first",
    sub: "stale-provider-first-account",
    email: "first@example.com",
  });
  const firstContext = await service.authorizeAiRequest(
    request(first.cookie),
    new MockResponse()
  );
  await service.reserveAiBudget(firstContext, {
    model: "gpt-5.6-terra",
    inputTokens: 0,
    maxOutputTokens: 10,
    minOutputTokens: 0,
  });
  await service.markAiProviderStarted(firstContext);

  now += 10_001;
  const second = await signIn(service, oauthClient, {
    code: "stale-provider-second",
    sub: "stale-provider-second-account",
    email: "second@example.com",
  });
  const secondContext = await service.authorizeAiRequest(
    request(second.cookie),
    new MockResponse()
  );
  assert.equal(secondContext.mode, "google");
  const stale = service.database
    .prepare(
      "SELECT state FROM inflight_requests WHERE reservation_id = ?"
    )
    .get(firstContext.reservationId);
  assert.equal(stale.state, "needs_reconciliation");
  await service.releaseAiRequest(secondContext, { providerCalled: false });
});

test("usage accounting rejects inconsistent total and reasoning counters", () => {
  assert.throws(
    () =>
      calculateUsageCostNanoUsd({
        inputTokens: 10,
        outputTokens: 5,
        reasoningTokens: 6,
        totalTokens: 15,
      }),
    (error) =>
      error instanceof AiAccessError && error.code === "usage_counts_invalid"
  );
  assert.throws(
    () =>
      calculateUsageCostNanoUsd({
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 16,
      }),
    (error) =>
      error instanceof AiAccessError && error.code === "usage_counts_invalid"
  );
});

test("status GET does not create devices and staged Google auth remains optional", async (t) => {
  const { service, oauthClient } = makeService({
    googleAuthEnabled: true,
    googleAuthRequired: false,
  });
  t.after(() => service.close());
  const anonymousStatus = await service.getPublicStatus(
    request(),
    new MockResponse()
  );
  assert.equal(anonymousStatus.mode, "google");
  assert.equal(anonymousStatus.authRequired, false);
  assert.equal(anonymousStatus.authenticated, false);
  assert.equal(
    service.database.prepare("SELECT COUNT(*) AS count FROM devices").get().count,
    0
  );
  assert.equal(
    (await service.authorizeAiRequest(request(), new MockResponse())).mode,
    "public"
  );

  const login = await signIn(service, oauthClient, {
    code: "staged-google-auth",
    sub: "staged-google-account",
    email: "staged@example.com",
  });
  const authenticatedStatus = await service.getPublicStatus(
    request(login.cookie),
    new MockResponse()
  );
  assert.equal(authenticatedStatus.mode, "google");
  assert.equal(authenticatedStatus.authenticated, true);
  const context = await service.authorizeAiRequest(
    request(login.cookie),
    new MockResponse()
  );
  assert.equal(context.mode, "google");
  await service.releaseAiRequest(context, { providerCalled: false });
});

test("status cleanup removes expired sessions without creating another device", async (t) => {
  let now = 1_800_000_000_000;
  const { service, oauthClient } = makeService({ now: () => now });
  t.after(() => service.close());
  await signIn(service, oauthClient, {
    code: "expiring-session",
    sub: "expiring-session-account",
    email: "expires@example.com",
  });
  assert.equal(
    service.database.prepare("SELECT COUNT(*) AS count FROM auth_sessions").get()
      .count,
    1
  );
  now += 30 * 24 * 60 * 60 * 1000 + 1;
  await service.getPublicStatus(request(), new MockResponse());
  assert.equal(
    service.database.prepare("SELECT COUNT(*) AS count FROM auth_sessions").get()
      .count,
    0
  );
  assert.equal(
    service.database.prepare("SELECT COUNT(*) AS count FROM devices").get().count,
    1
  );
});

test("OAuth cleanup removes expired orphan devices without deleting the current device", async (t) => {
  let now = 1_800_000_000_000;
  const { service } = makeService({ now: () => now });
  t.after(() => service.close());
  const currentStart = new MockResponse();
  await service.beginGoogleLogin(
    request("", {
      [INSTALLATION_SECRET_HEADER]: "current-installation-secret",
    }),
    currentStart
  );
  await service.beginGoogleLogin(
    request("", {
      [INSTALLATION_SECRET_HEADER]: "expired-installation-secret",
    }),
    new MockResponse()
  );
  assert.equal(
    service.database.prepare("SELECT COUNT(*) AS count FROM devices").get().count,
    2
  );

  now += 10 * 60 * 1000 + 1;
  await service.beginGoogleLogin(
    request(cookieHeader(currentStart)),
    new MockResponse()
  );
  assert.equal(
    service.database.prepare("SELECT COUNT(*) AS count FROM devices").get().count,
    1
  );
  assert.equal(
    service.database
      .prepare("SELECT COUNT(*) AS count FROM oauth_transactions")
      .get().count,
    1
  );
});

test("Google auth enforcement flags reject unsafe or contradictory values", () => {
  assert.throws(
    () =>
      createAiAccessService({
        environment: { AI_GOOGLE_AUTH_REQUIRED: "tru" },
        databasePath: ":memory:",
      }),
    /AI_GOOGLE_AUTH_REQUIRED must be 0, 1, true, or false/
  );
  assert.throws(
    () =>
      createAiAccessService({
        environment: { AI_GOOGLE_AUTH_ENABLED: "yes" },
        databasePath: ":memory:",
      }),
    /AI_GOOGLE_AUTH_ENABLED must be 0, 1, true, or false/
  );
  assert.throws(
    () =>
      createAiAccessService({
        environment: {},
        googleAuthEnabled: false,
        googleAuthRequired: true,
        databasePath: ":memory:",
      }),
    /cannot be enabled while AI_GOOGLE_AUTH_ENABLED is disabled/
  );
});

test("Google-enabled mode requires persistent SQLite unless tests opt in explicitly", () => {
  assert.throws(
    () =>
      createAiAccessService({
        environment: {},
        googleAuthEnabled: true,
        databasePath: ":memory:",
      }),
    /requires a persistent AI_ACCESS_DB_PATH/
  );
  const service = createAiAccessService({
    environment: {},
    googleAuthEnabled: true,
    databasePath: ":memory:",
    allowInMemoryDatabaseForTests: true,
  });
  service.close();
});

test("unknown price catalog versions fail before seeding current rates", () => {
  assert.throws(
    () =>
      createAiAccessService({
        environment: { AI_PRICE_CATALOG_VERSION: "future-unreviewed-prices" },
        databasePath: ":memory:",
      }),
    /AI_PRICE_CATALOG_VERSION future-unreviewed-prices is not supported/
  );
});

test("Google mode reports missing server configuration as a typed 503", async (t) => {
  const service = createAiAccessService({
    environment: { AI_GOOGLE_AUTH_REQUIRED: "1" },
    databasePath: ":memory:",
    allowInMemoryDatabaseForTests: true,
  });
  t.after(() => service.close());
  await assert.rejects(
    service.authorizeAiRequest(request(), new MockResponse()),
    (error) =>
      error instanceof AiAccessError &&
      error.status === 503 &&
      error.code === "google_auth_not_configured"
  );
});

test("account projects and legacy instructions persist without spending AI credits", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "workspace-code", sub: "workspace-account", email: "workspace@example.com" });
  service.database.exec("UPDATE google_accounts SET spent_nano_usd = grant_nano_usd; UPDATE devices SET spent_nano_usd = grant_nano_usd;");
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const empty = service.readAccountWorkspace(context);
  assert.equal(empty.accountKey, context.accountKey);
  assert.deepEqual(Object.keys(empty.documents), ["files", "instruction"]);
  assert.equal(empty.documents.files.data, null);
  assert.equal(empty.documents.instruction.schemaVersion, 2);
  const files = { schemaVersion: 2, files: { "main.c": "int main(void) { return 0; }\n" }, fileGroups: {}, miniProjects: {}, current: "main.c",
    authorship: { "main.c": { schemaVersion: 1, lines: ["original", "human"], updatedAt: 3 } } };
  const instruction = { schemaVersion: 1, revision: 4, markdown: "# Project\n", skillRefs: [{ id: "initialization", version: "1.0.0" }],
    authorship: { schemaVersion: 1, lines: ["original", "ai"], updatedAt: 4 } };
  for (const [type, data] of [["files", files], ["instruction", instruction]]) {
    assert.equal(service.writeAccountWorkspace(context, type, {
      baseRevision: 0, expectedAccountKey: context.accountKey, data,
    }).document.revision, 1);
  }
  const stored = service.readAccountWorkspace(context);
  assert.deepEqual(stored.documents.files.data, files);
  assert.deepEqual(stored.documents.instruction.data, instruction);
});

test("retired chat records are preserved verbatim without loading or accepting new chat writes", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "chat-recovery", sub: "chat-recovery-account", email: "recovery@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  // A damaged legacy payload must not prevent the current project workspace from opening.
  const payload = '{"legacyChat":"recoverable bytes"';
  service.database.prepare(`INSERT INTO account_workspace_snapshots
    (account_hash,data_type,revision,schema_version,payload_json,payload_bytes,created_at,updated_at)
    VALUES (?, 'chats', 7, 1, ?, ?, 1, 2)`).run(context.accountHash,payload,Buffer.byteLength(payload));
  assert.deepEqual(Object.keys(service.readAccountWorkspace(context).documents), ["files", "instruction"]);
  assert.throws(() => service.writeAccountWorkspace(context, "chats", {
    baseRevision: 7, expectedAccountKey: context.accountKey, data: { schemaVersion: 1, chats: [] },
  }), error => error instanceof AiAccessError && error.status === 404 && error.code === "account_data_type_not_found");
  const stored = service.database.prepare("SELECT payload_json,revision FROM account_workspace_snapshots WHERE account_hash = ? AND data_type = 'chats'").get(context.accountHash);
  assert.equal(stored.payload_json, payload);
  assert.equal(stored.revision, 7);
});

test("account workspace is isolated by Google account and rejects stale revisions", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const first = await signIn(service, oauthClient, { code: "workspace-first", sub: "workspace-first-account", email: "first@example.com" });
  const secondDevice = await signIn(service, oauthClient, { code: "workspace-second-device", sub: "workspace-first-account", email: "first@example.com" });
  const other = await signIn(service, oauthClient, { code: "workspace-other", sub: "workspace-other-account", email: "other@example.com" });
  const firstContext = service.authenticateAccountRequest(request(first.cookie), new MockResponse());
  const secondDeviceContext = service.authenticateAccountRequest(request(secondDevice.cookie), new MockResponse());
  const otherContext = service.authenticateAccountRequest(request(other.cookie), new MockResponse());
  const data = { schemaVersion: 2, files: {}, authorship: {}, fileGroups: {}, miniProjects: {}, current: null };
  service.writeAccountWorkspace(firstContext, "files", { baseRevision: 0, expectedAccountKey: firstContext.accountKey, data });
  assert.equal(firstContext.accountKey, secondDeviceContext.accountKey);
  assert.notEqual(firstContext.accountKey, otherContext.accountKey);
  assert.deepEqual(service.readAccountWorkspace(secondDeviceContext).documents.files.data, data);
  assert.equal(service.readAccountWorkspace(otherContext).documents.files.data, null);
  assert.throws(() => service.writeAccountWorkspace(secondDeviceContext, "files", {
    baseRevision: 0, expectedAccountKey: secondDeviceContext.accountKey, data,
  }), error => error instanceof AiAccessError && error.status === 409 && error.code === "account_data_revision_conflict");
  assert.throws(() => service.writeAccountWorkspace(firstContext, "files", {
    baseRevision: 1, expectedAccountKey: firstContext.accountKey, data: { ...data, instructionDocument: { schemaVersion: 1 } },
  }), error => error instanceof AiAccessError && error.code === "project_instruction_storage_forbidden");
});

test("account workspace validates authentication, schemas, authorship and payload limits", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  assert.throws(() => service.authenticateAccountRequest(request(), new MockResponse()), error => error instanceof AiAccessError && error.status === 401);
  const login = await signIn(service, oauthClient, { code: "workspace-limits", sub: "workspace-limits-account", email: "limits@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const files = { schemaVersion: 2, files: {}, fileGroups: {}, miniProjects: {}, current: null };
  assert.throws(() => service.writeAccountWorkspace(context, "files", { baseRevision: 0, data: files }),
    error => error instanceof AiAccessError && error.code === "expected_account_key_required");
  assert.throws(() => service.writeAccountWorkspace(context, "files", {
    baseRevision: 0, expectedAccountKey: "other_account_key_123456789012345678901234567890", data: files,
  }), error => error instanceof AiAccessError && error.status === 409 && error.code === "account_workspace_account_mismatch");
  const save = (type, data) => service.writeAccountWorkspace(context, type, { baseRevision: 0, expectedAccountKey: context.accountKey, data });
  assert.throws(() => save("files", { ...files, schemaVersion: 1 }), error => error.code === "invalid_account_data_schema");
  assert.throws(() => save("files", { ...files, files: { "main.c": "line one\nline two" }, current: "main.c",
    authorship: { "missing.c": { schemaVersion: 1, lines: ["human"], updatedAt: 1 } } }),
    error => error instanceof AiAccessError && error.code === "invalid_account_data");
  assert.throws(() => save("instruction", { schemaVersion: 1, revision: 0, markdown: "# Instruction\n", skillRefs: [],
    authorship: { schemaVersion: 1, lines: ["human"], updatedAt: 1 } }),
    error => error instanceof AiAccessError && error.code === "invalid_account_data");
  assert.throws(() => save("files", { ...files, files: { "large.c": "x".repeat(4 * 1024 * 1024) } }),
    error => error instanceof AiAccessError && error.status === 413 && error.code === "account_data_too_large");
  assert.throws(() => save("instruction", { schemaVersion: 1, revision: 0, markdown: "x".repeat(128 * 1024 + 1), skillRefs: [] }),
    error => error instanceof AiAccessError && error.status === 400);
  assert.equal(ACCOUNT_WORKSPACE_MAX_BYTES.chats, undefined);
  assert.equal(ACCOUNT_WORKSPACE_MAX_BYTES.files, 4 * 1024 * 1024);
  assert.equal(ACCOUNT_WORKSPACE_MAX_BYTES.instruction, 256 * 1024);
});

test("AI access database migrates with unified project storage, editable profile names and metering receipts", (t) => {
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "uartdebug-ai-schema-")
  );
  const databasePath = path.join(temporaryDirectory, "ai-access.sqlite");
  const initial = makeService({ databasePath }).service;
  removeReceiptSchema(initial.database);
  initial.database.exec(
    "ALTER TABLE google_accounts DROP COLUMN display_name_override; ALTER TABLE google_accounts DROP COLUMN display_name; DROP TABLE account_workspace_snapshots; PRAGMA user_version = 1;"
  );
  initial.close();

  const { service } = makeService({ databasePath });
  t.after(() => {
    service.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });
  assert.equal(AI_ACCESS_SCHEMA_VERSION, 7);
  assert.equal(
    Number(service.database.prepare("PRAGMA user_version").get().user_version),
    AI_ACCESS_SCHEMA_VERSION
  );
  const table = service.database
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'account_workspace_snapshots'"
    )
    .get();
  assert.match(String(table?.sql || ""), /instruction/);
});

test("schema 6 migration counts historical charges once and preserves overlapping or unresolved holds", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "uartdebug-legacy-usage-"));
  const databasePath = path.join(directory, "legacy.sqlite");
  const initial = makeService({databasePath});
  let service = initial.service;
  t.after(() => { service.close(); fs.rmSync(directory, {recursive: true, force: true}); });
  const login = await signIn(service, initial.oauthClient, {code: "legacy-cost", sub: "legacy-cost", email: "legacy-cost@example.com"});
  const quote = {model: "gpt-5.6-terra", inputTokens: 100, maxOutputTokens: 100, minOutputTokens: 0};
  const settledUsage = {requestId: "old-completed", ...providerMetering([{responseId: "old-receipt", usage: {inputTokens: 100, outputTokens: 10}}])};
  let settledContext;
  for (const requestId of ["old-completed", "old-interrupted"]) {
    const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse(), {requestId});
    await service.reserveAiBudget(context, quote);
    await service.markAiProviderStarted(context);
    if (requestId === "old-completed") {
      settledContext = context;
      await service.recordAiUsage(context, settledUsage);
    } else {
      await service.releaseAiRequest(context, {providerCalled: true});
    }
  }
  removeReceiptSchema(service.database);
  service.database.exec("PRAGMA user_version=6");
  service.database.exec(`INSERT INTO inflight_requests
      (reservation_id, request_id, device_id, source_device_id, account_hash, reserved_nano_usd, state, created_at, expires_at)
    SELECT 'duplicate-legacy-hold', 'old-completed', device_id, source_device_id, account_hash,
           12345, 'needs_reconciliation', created_at, expires_at FROM inflight_requests WHERE request_id='old-interrupted'`);
  const ledger = service.database.prepare("SELECT * FROM usage_ledger").get();
  const pending = service.database.prepare("SELECT * FROM inflight_requests WHERE request_id='old-interrupted'").get();
  service.close();
  service = makeService({databasePath}).service;
  assert.deepEqual(service.database.prepare("SELECT * FROM usage_ledger").get(), ledger);
  const {extended_receipt_count, provider_step_started, ...preserved} =
    service.database.prepare("SELECT * FROM inflight_requests WHERE request_id='old-interrupted'").get();
  assert.deepEqual(preserved, {...pending});
  assert.equal(extended_receipt_count, 0);
  assert.equal(provider_step_started, 0);
  const repeat = await service.recordAiUsage({...settledContext, reservationId: "duplicate-legacy-hold"}, settledUsage);
  assert.equal(repeat.duplicate, true);
  const rows = service.database.prepare("SELECT * FROM ai_request_usage ORDER BY request_id").all();
  assert.equal(rows.length, 2, "an unresolved duplicate hold cannot count the settled request twice");
  const [complete, interrupted] = rows;
  assert.equal(complete.confirmed_cost_nano_usd, ledger.cost_nano_usd);
  assert.equal(complete.receipt_count, null);
  assert.equal(complete.state, "settled");
  assert.equal(complete.reservation_state, "needs_reconciliation");
  assert.equal(complete.remaining_hold_nano_usd, 12345, "an already debited charge cannot reduce a separate outstanding hold");
  assert.equal(interrupted.confirmed_cost_nano_usd, null);
  assert.equal(interrupted.input_tokens, null);
  assert.equal(interrupted.remaining_hold_nano_usd, pending.reserved_nano_usd);
});

test("canvas v2 and a public YAML specification survive account synchronization", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {
    code: "canvas-workspace", sub: "canvas-workspace-account", email: "canvas@example.com",
  });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const canvas = {
    schemaVersion: 2, revision: 9, locale: "ru", markdown: "# Задача\nМигать светодиодом.",
    target: { mcu: "attiny1624", packageName: "SOIC-14" },
    annotations: [{ id: "period-question", kind: "question", anchor: { quote: "Мигать светодиодом", line: 2 }, message: "Какой период?", status: "open", answer: "Одна секунда" }],
    authorship: { schemaVersion: 1, lines: ["human", "human"], updatedAt: 8 },
  };
  const files = {
    schemaVersion: 2,
    files: { "blink.c": "int main(void) {}", "blink.ru.md": "# Мигание", "blink.yaml": 'schemaVersion: 1\nlanguage: "ru"\n' },
    fileGroups: { "blink.yaml": { groupId: "blink", role: "specification" } },
    miniProjects: { blink: { source: "blink.c", guide: "blink.ru.md", specification: "blink.yaml", canvas } },
    current: "blink.yaml",
  };
  for (const [type, data] of [["instruction", canvas], ["files", files]]) {
    service.writeAccountWorkspace(context, type, { baseRevision: 0, expectedAccountKey: context.accountKey, data });
  }
  const stored = service.readAccountWorkspace(context);
  assert.equal(stored.documents.instruction.schemaVersion, 2);
  assert.deepEqual(stored.documents.instruction.data, canvas);
  assert.deepEqual(stored.documents.files.data, files);
  assert.throws(() => service.writeAccountWorkspace(context, "instruction", {
    baseRevision: 1, expectedAccountKey: context.accountKey,
    data: { schemaVersion: 1, revision: 10, markdown: "Old cached client", skillRefs: [] },
  }), (error) => error.code === "account_data_schema_downgrade" && error.status === 409);
  assert.deepEqual(service.readAccountWorkspace(context).documents.instruction.data, canvas);
  assert.throws(() => service.writeAccountWorkspace(context, "instruction", {
    baseRevision: 0, expectedAccountKey: context.accountKey, data: canvas,
  }), (error) => error.code === "account_data_revision_conflict");
  assert.throws(() => service.writeAccountWorkspace(context, "instruction", {
    baseRevision: 1, expectedAccountKey: context.accountKey, data: { ...canvas, skillRefs: [] },
  }), (error) => error.code === "invalid_account_data");
  assert.throws(() => service.writeAccountWorkspace(context, "instruction", {
    baseRevision: 1, expectedAccountKey: context.accountKey, data: { ...canvas, annotations: [canvas.annotations[0], canvas.annotations[0]] },
  }), (error) => error.code === "invalid_account_data");
});

function unifiedProjectsFixture() {
  const canvas = (markdown) => ({
    schemaVersion: 2, revision: 2, locale: "en", markdown, annotations: [],
    target: { mcu: "attiny1624", packageName: "SOIC-14" },
    authorship: { schemaVersion: 1, lines: ["human"], updatedAt: 1 },
  });
  return {
    schemaVersion: 3,
    files: { "blink.c": "int main(void) {}", "blink.md": "# Description", "blink.yaml": "device: ATtiny1624" },
    fileGroups: {},
    miniProjects: { blink: {
      files: { source: "blink.c", guide: "blink.md", specification: "blink.yaml" },
      guides: { en: { fileName: "blink.md", locale: "en" } },
      defaultLocale: "en", selectedLocale: "en", canvas: canvas("Blink the LED."),
    } },
    current: "blink.c", draftCanvas: canvas("Next project draft"),
  };
}

function projectConversationFixture(content = "Explain this project.") {
  return { schemaVersion: 1, draft: "Follow-up question", messages: [
    { id: "question-1", role: "user", content, createdAt: 1, status: "complete" },
    { id: "answer-1", role: "assistant", content: "The program blinks an LED.", createdAt: 2, status: "complete" },
  ] };
}

function projectChatsFixture() {
  const thread = (id, title, content) => {
    const { schemaVersion, ...conversation } = projectConversationFixture(content);
    return { id, title, ...conversation };
  };
  return { schemaVersion: 2, activeThreadId: "interrupts", threads: [
    thread("timing", "Hardware timing", "Explain the clock settings."),
    thread("interrupts", "Прерывания", "Explain the interrupt handler."),
  ] };
}

function managedProjectChatsFixture(collection = projectChatsFixture()) {
  return { ...collection, schemaVersion: 3, threads: collection.threads.map((thread, index) => ({
    ...thread, pinned: index === 0, archived: index === 1, titleMode: index === 0 ? "manual" : "auto",
    messages: thread.messages.map(message => message.role === "user" ? { ...message, requestSource: "review" } : message),
  })) };
}

function currentProjectChatsFixture() {
  const collection = managedProjectChatsFixture();
  return { ...collection, schemaVersion: 4, threads: collection.threads.map(({ pinned, archived, ...thread }) => thread) };
}

function nearLimitConversation({ omitStatus = false, pending = false } = {}) {
  const value = { schemaVersion: 1, draft: "A preserved draft", messages: Array.from({ length: 8 }, (_, index) => ({
    id: `near-limit-${index}`, role: "user", content: index < 7 ? "x".repeat(32 * 1024) : "", createdAt: index, status: "complete",
  })) };
  if (omitStatus) for (const message of value.messages) delete message.status;
  if (pending) value.messages.unshift({ id: "pending", role: "assistant", content: "", createdAt: 0, status: "pending" });
  value.messages.at(-1).content = "x".repeat(256 * 1024 - Buffer.byteLength(JSON.stringify(value)));
  assert.equal(Buffer.byteLength(JSON.stringify(value)), 256 * 1024);
  return value;
}

function nearLimitChatCollection({ pending = false } = {}) {
  const threads = Array.from({ length: 9 }, (_, index) => {
    const thread = { id: `large-${index}`, title: `Preserved chat ${index}`, draft: `Draft ${index}`,
      messages: Array.from({ length: 7 }, (_, messageIndex) => ({
        id: `m-${messageIndex}`, role: "user", content: messageIndex < 6 ? "x".repeat(32 * 1024) : "", createdAt: messageIndex, status: "complete",
      })) };
    thread.messages[6].content = "x".repeat(229900 - Buffer.byteLength(JSON.stringify(thread)));
    return thread;
  });
  if (pending) threads[0].messages.unshift({ id: "pending", role: "assistant", content: "", createdAt: 0, status: "pending" });
  const value = { schemaVersion: 2, activeThreadId: threads[0].id, threads };
  const final = { id: "final", role: "user", content: "", createdAt: 8, status: "complete" };
  threads.at(-1).messages.push(final);
  final.content = "x".repeat(2 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(value)));
  assert.equal(Buffer.byteLength(JSON.stringify(value)), 2 * 1024 * 1024);
  return value;
}

test("project and draft conversations save atomically with their workspace without reviving the legacy chat store", async (t) => {
  const { service, oauthClient } = makeService(); t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "project-chat", sub: "project-chat-account", email: "chat@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const data = unifiedProjectsFixture();
  data.draftConversation = projectConversationFixture("Plan a new project.");
  data.miniProjects.blink.conversation = projectConversationFixture();
  const beforeCredits = service.database.prepare("SELECT grant_nano_usd, spent_nano_usd FROM google_accounts").all();
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data });
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, data);
  const changed = structuredClone(data);
  changed.miniProjects.blink.conversation.messages.push({ id: "interrupted-2", role: "assistant", content: "Request interrupted.", createdAt: 3, status: "error" });
  changed.draftConversation.draft = "Another draft";
  assert.throws(() => service.writeAccountWorkspace(context, "files", {
    baseRevision: 0, expectedAccountKey: context.accountKey, data: changed,
  }), error => error.code === "account_data_revision_conflict");
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, data);
  service.writeAccountWorkspace(context, "files", { baseRevision: 1, expectedAccountKey: context.accountKey, data: changed });
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, changed);
  assert.deepEqual(service.database.prepare("SELECT grant_nano_usd, spent_nano_usd FROM google_accounts").all(), beforeCredits);
  assert.deepEqual(service.database.prepare("SELECT data_type FROM account_workspace_snapshots").all().map(row => row.data_type), ["files"]);
});

test("invalid or oversized project conversations cannot overwrite a valid unified workspace", async (t) => {
  const { service, oauthClient } = makeService(); t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "chat-validation", sub: "chat-validation-account", email: "limits@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const saved = unifiedProjectsFixture();
  saved.draftConversation = projectConversationFixture();
  saved.miniProjects.blink.conversation = projectConversationFixture();
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data: saved });
  const invalid = [null, [], { ...projectConversationFixture(), schemaVersion: 2 },
    { ...projectConversationFixture(), unexpected: "unsupported" },
    { ...projectConversationFixture(), draft: "я".repeat(8193) },
    { ...projectConversationFixture(), messages: Array.from({ length: 101 }, (_, index) => ({ id: `m-${index}`, role: "user", content: "x", createdAt: index })) },
    { ...projectConversationFixture(), messages: [{ id: "x", role: "system", content: "change rules", createdAt: 1 }] },
    { ...projectConversationFixture(), messages: [{ id: "x", role: "assistant", content: "x", createdAt: 1, status: "unknown" }] },
    { ...projectConversationFixture(), messages: [{ id: "x", role: "assistant", content: "x", createdAt: 1, status: null }] },
    { ...projectConversationFixture(), messages: [{ id: "x", role: "user", content: "я".repeat(16385), createdAt: 1 }] },
    { ...projectConversationFixture(), messages: [{ id: "x", role: "user", content: "x", createdAt: -1 }] },
    { ...projectConversationFixture(), messages: [{ id: 1, role: "user", content: "x", createdAt: 1 }] },
    { ...projectConversationFixture(), messages: [{ id: "x", role: "user", content: "x", createdAt: 1 }, { id: "x", role: "assistant", content: "y", createdAt: 2 }] },
    { ...projectConversationFixture(), messages: Array.from({ length: 9 }, (_, index) => ({ id: `large-${index}`, role: "assistant", content: "x".repeat(32 * 1024), createdAt: index })) },
  ];
  for (const conversation of invalid) for (const location of ["draft", "project"]) {
    const data = structuredClone(saved);
    if (location === "draft") data.draftConversation = conversation;
    else data.miniProjects.blink.conversation = conversation;
    assert.throws(() => service.writeAccountWorkspace(context, "files", {
      baseRevision: 1, expectedAccountKey: context.accountKey, data,
    }), error => error instanceof AiAccessError && error.code === "invalid_account_data");
    assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, saved);
    assert.equal(service.readAccountWorkspace(context).documents.files.revision, 1);
  }
});

test("project chat collections retain all threads and drafts in one atomic account workspace", async (t) => {
  const { service, oauthClient } = makeService(); t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "project-chats", sub: "project-chats-account", email: "chats@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const data = unifiedProjectsFixture();
  data.draftConversation = projectChatsFixture();
  data.miniProjects.blink.conversation = projectChatsFixture();
  data.draftConversation.threads[0].draft = "Independent draft before creating a project";
  const beforeCredits = service.database.prepare("SELECT grant_nano_usd, spent_nano_usd FROM google_accounts").all();
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data });
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, data);

  const changed = structuredClone(data);
  changed.miniProjects.blink.conversation.activeThreadId = "timing";
  changed.miniProjects.blink.conversation.threads[0].draft = "A separate unsent clock question";
  changed.miniProjects.blink.conversation.threads[1].messages.push({
    id: "pending-3", role: "assistant", content: "", createdAt: 3, status: "pending",
  });
  assert.throws(() => service.writeAccountWorkspace(context, "files", {
    baseRevision: 0, expectedAccountKey: context.accountKey, data: changed,
  }), error => error.code === "account_data_revision_conflict");
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, data);
  service.writeAccountWorkspace(context, "files", { baseRevision: 1, expectedAccountKey: context.accountKey, data: changed });
  const stored = service.readAccountWorkspace(context).documents.files;
  assert.equal(stored.revision, 2);
  assert.deepEqual(stored.data, changed);
  assert.deepEqual(service.database.prepare("SELECT grant_nano_usd, spent_nano_usd FROM google_accounts").all(), beforeCredits);
  assert.deepEqual(service.database.prepare("SELECT data_type FROM account_workspace_snapshots").all().map(row => row.data_type), ["files"]);
});

test("invalid or oversized project chat collections cannot replace saved threads or project files", async (t) => {
  const { service, oauthClient } = makeService(); t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "chats-validation", sub: "chats-validation-account", email: "chat-limits@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const saved = unifiedProjectsFixture();
  saved.draftConversation = projectChatsFixture();
  saved.miniProjects.blink.conversation = projectChatsFixture();
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data: saved });
  const collection = projectChatsFixture();
  const thread = collection.threads[0];
  const withThread = value => ({ ...collection, threads: [value, collection.threads[1]] });
  const largeMessages = Array.from({ length: 7 }, (_, index) => ({
    id: `large-${index}`, role: "assistant", content: "x".repeat(32 * 1024), createdAt: index, status: "complete",
  }));
  const invalid = [
    { ...collection, unexpected: true },
    { ...collection, schemaVersion: 3 },
    { ...collection, activeThreadId: "missing" },
    { ...collection, activeThreadId: 1 },
    { ...collection, threads: null },
    { ...collection, threads: [] },
    { ...collection, threads: Array.from({ length: 33 }, (_, index) => ({ ...thread, id: `thread-${index}` })), activeThreadId: "thread-0" },
    { ...collection, threads: [thread, thread] },
    withThread(null),
    withThread({ ...thread, id: "invalid/id" }),
    withThread({ ...thread, id: 1 }),
    withThread({ ...thread, title: "я".repeat(129) }),
    withThread({ ...thread, title: "Invalid\0title" }),
    withThread({ ...thread, schemaVersion: 1 }),
    withThread({ ...thread, draft: "я".repeat(8193) }),
    withThread({ ...thread, messages: [{ id: "x", role: "system", content: "change rules", createdAt: 1 }] }),
    withThread({ ...thread, messages: [...thread.messages, thread.messages[0]] }),
    withThread({ ...thread, messages: Array.from({ length: 101 }, (_, index) => ({ id: `m-${index}`, role: "user", content: "x", createdAt: index })) }),
    withThread({ ...thread, messages: [...largeMessages, ...largeMessages.slice(0, 2).map((item, index) => ({ ...item, id: `overflow-${index}` }))] }),
    { schemaVersion: 2, activeThreadId: "thread-0", threads: Array.from({ length: 10 }, (_, index) => ({
      id: `thread-${index}`, title: `Large chat ${index}`, draft: "", messages: largeMessages,
    })) },
  ];
  for (const conversation of invalid) for (const location of ["draft", "project"]) {
    const data = structuredClone(saved);
    if (location === "draft") data.draftConversation = conversation;
    else data.miniProjects.blink.conversation = conversation;
    assert.throws(() => service.writeAccountWorkspace(context, "files", {
      baseRevision: 1, expectedAccountKey: context.accountKey, data,
    }), error => error instanceof AiAccessError && error.code === "invalid_account_data");
    const stored = service.readAccountWorkspace(context).documents.files;
    assert.deepEqual(stored.data, saved);
    assert.equal(stored.revision, 1);
  }
});

test("cached clients cannot discard a retained UartDebug3 reference group", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "reference-project", sub: "reference-owner", email: "reference@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const saved = unifiedProjectsFixture();
  const project = saved.miniProjects.blink;
  Object.assign(project, {
    title: "Blink",
    contract: "uartdebug-project/v3",
    referenceFiles: ["md", "yaml", "c"].map(extension => ({
      name: "Blink.1." + extension, content: "Saved " + extension + "\r\n",
    })),
  });
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data: saved });
  for (const contract of ["uartdebug-project/v2", "uartdebug-project/v3"]) {
    const stale = structuredClone(saved);
    stale.miniProjects.blink.contract = contract;
    delete stale.miniProjects.blink.referenceFiles;
    assert.throws(() => service.writeAccountWorkspace(context, "files", {
      baseRevision: 1, expectedAccountKey: context.accountKey, data: stale,
    }), error => error.status === 409 && error.code === "account_workspace_migration_required");
  }
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, saved);
});

test("cached single-chat clients cannot downgrade saved project chat collections at the current revision", async (t) => {
  const { service, oauthClient } = makeService(); t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "chats-upgrade", sub: "chats-upgrade-account", email: "chat-upgrade@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const saved = unifiedProjectsFixture();
  saved.draftConversation = projectChatsFixture();
  saved.miniProjects.blink.conversation = projectChatsFixture();
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data: saved });
  const downgrade = [
    data => { data.draftConversation = projectConversationFixture(); },
    data => { delete data.draftConversation; },
    data => { data.miniProjects.blink.conversation = projectConversationFixture(); },
    data => { delete data.miniProjects.blink.conversation; },
  ];
  for (const change of downgrade) {
    const incoming = structuredClone(saved);
    change(incoming);
    incoming.files["blink.c"] = "This unrelated change must also remain unapplied.";
    assert.throws(() => service.writeAccountWorkspace(context, "files", {
      baseRevision: 1, expectedAccountKey: context.accountKey, data: incoming,
    }), error => error.status === 409 && error.code === "account_workspace_migration_required" && /Refresh/.test(error.message));
    const stored = service.readAccountWorkspace(context).documents.files;
    assert.equal(stored.revision, 1);
    assert.deepEqual(stored.data, saved);
  }

  // The guard protects existing collections, not the legacy format in a newly
  // created project or a deliberate deletion of an entire project.
  const added = structuredClone(saved);
  const fresh = unifiedProjectsFixture();
  for (const [name, content] of Object.entries(fresh.files)) added.files[name.replace("blink", "new")] = content;
  added.miniProjects.new = { ...fresh.miniProjects.blink,
    files: { source: "new.c", guide: "new.md", specification: "new.yaml" },
    guides: { en: { fileName: "new.md", locale: "en" } }, conversation: projectConversationFixture() };
  service.writeAccountWorkspace(context, "files", { baseRevision: 1, expectedAccountKey: context.accountKey, data: added });
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, added);
  const deleted = structuredClone(added);
  delete deleted.miniProjects.blink;
  for (const name of ["blink.c", "blink.md", "blink.yaml"]) delete deleted.files[name];
  deleted.current = "new.c";
  service.writeAccountWorkspace(context, "files", { baseRevision: 2, expectedAccountKey: context.accountKey, data: deleted });
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, deleted);
});

test("legacy managed chats retain their original metadata and review source until migration", async (t) => {
  const { service, oauthClient } = makeService(); t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "managed-chats", sub: "managed-chats-account", email: "managed@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const data = unifiedProjectsFixture();
  data.draftConversation = managedProjectChatsFixture();
  data.miniProjects.blink.conversation = managedProjectChatsFixture();
  const renamedEmpty = data.miniProjects.blink.conversation.threads[0];
  renamedEmpty.title = "Register allocation review";
  renamedEmpty.messages = [];
  renamedEmpty.draft = "An independently saved first message";
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data });
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, data);

  const changed = structuredClone(data);
  // The project and its draft are one snapshot, so moving an entire collection
  // cannot save its source clearing separately from the destination's chats.
  changed.miniProjects.blink.conversation = structuredClone(changed.draftConversation);
  changed.draftConversation = { schemaVersion: 3, activeThreadId: "empty", threads: [{
    id: "empty", title: "New chat", messages: [], draft: "", pinned: false, archived: false, titleMode: "auto",
  }] };
  assert.throws(() => service.writeAccountWorkspace(context, "files", {
    baseRevision: 0, expectedAccountKey: context.accountKey, data: changed,
  }), error => error.code === "account_data_revision_conflict");
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, data);
  service.writeAccountWorkspace(context, "files", { baseRevision: 1, expectedAccountKey: context.accountKey, data: changed });
  const stored = service.readAccountWorkspace(context).documents.files;
  assert.equal(stored.revision, 2);
  assert.deepEqual(stored.data, changed);
  assert.equal(stored.data.miniProjects.blink.conversation.activeThreadId, "interrupts", "the active chat may remain archived for reading");
  assert.equal(stored.data.miniProjects.blink.conversation.threads[1].archived, true);
});

test("invalid managed chat metadata and message sources cannot overwrite the workspace", async (t) => {
  const { service, oauthClient } = makeService(); t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "managed-chat-limits", sub: "managed-chat-limits-account", email: "managed-limits@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const saved = unifiedProjectsFixture();
  saved.draftConversation = managedProjectChatsFixture();
  saved.miniProjects.blink.conversation = managedProjectChatsFixture();
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data: saved });
  const collection = managedProjectChatsFixture(), thread = collection.threads[0];
  const withThread = value => ({ ...collection, threads: [value, collection.threads[1]] });
  const without = key => { const value = { ...thread }; delete value[key]; return withThread(value); };
  const oldCollection = projectChatsFixture(), oldThread = oldCollection.threads[0];
  const { schemaVersion, ...boundaryContent } = nearLimitConversation({ omitStatus: true });
  const contentOverflow = { ...thread, ...boundaryContent };
  contentOverflow.messages.at(-1).content += "x";
  const largeMessages = Array.from({ length: 7 }, (_, index) => ({
    id: `large-${index}`, role: "assistant", content: "x".repeat(32 * 1024), createdAt: index,
  }));
  const invalid = [
    without("pinned"), without("archived"), without("titleMode"),
    withThread({ ...thread, pinned: 1 }), withThread({ ...thread, pinned: "false" }),
    withThread({ ...thread, archived: null }), withThread({ ...thread, archived: "true" }),
    withThread({ ...thread, titleMode: "custom" }), withThread({ ...thread, titleMode: null }),
    withThread({ ...thread, title: "я".repeat(129) }),
    withThread({ ...thread, requestSource: "review" }),
    withThread({ ...thread, messages: [{ ...thread.messages[0], requestSource: "generate" }] }),
    withThread({ ...thread, messages: [{ ...thread.messages[0], requestSource: null }] }),
    withThread({ ...thread, messages: [{ ...thread.messages[1], requestSource: "review" }] }),
    withThread(contentOverflow),
    { ...collection, activeThreadId: "large-0", threads: Array.from({ length: 10 }, (_, index) => ({
      ...thread, id: `large-${index}`, messages: largeMessages,
    })) },
    { ...oldCollection, threads: [{ ...oldThread, pinned: false }, oldCollection.threads[1]] },
    { ...oldCollection, threads: [{ ...oldThread, titleMode: "manual" }, oldCollection.threads[1]] },
    { ...oldCollection, threads: [{ ...oldThread, messages: [{ ...oldThread.messages[0], requestSource: "message" }] }, oldCollection.threads[1]] },
    { ...projectConversationFixture(), messages: [{ ...projectConversationFixture().messages[0], requestSource: "review" }] },
  ];
  for (const conversation of invalid) for (const location of ["draft", "project"]) {
    const data = structuredClone(saved);
    if (location === "draft") data.draftConversation = conversation;
    else data.miniProjects.blink.conversation = conversation;
    assert.throws(() => service.writeAccountWorkspace(context, "files", {
      baseRevision: 1, expectedAccountKey: context.accountKey, data,
    }), error => error instanceof AiAccessError && error.code === "invalid_account_data");
    const stored = service.readAccountWorkspace(context).documents.files;
    assert.equal(stored.revision, 1);
    assert.deepEqual(stored.data, saved);
  }
});

test("near-limit legacy chats migrate through the real frontend without losing history or storage compatibility", async (t) => {
  const { normalize } = require("../public/avr-project-chat");
  const { validateStoredConversation } = require("../backend/avr-conversation-contract");
  const { service, oauthClient } = makeService(); t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "chat-budget-migration", sub: "chat-budget-migration-account", email: "chat-budget@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  let revision = 0;
  const previouslyArchived = managedProjectChatsFixture(nearLimitChatCollection());
  previouslyArchived.activeThreadId = previouslyArchived.threads[1].id;
  const fixtures = [
    { legacy: nearLimitConversation() },
    { legacy: nearLimitConversation({ omitStatus: true }) },
    { legacy: nearLimitConversation({ omitStatus: true, pending: true }), recoverPending: true },
    { legacy: nearLimitChatCollection() },
    { legacy: nearLimitChatCollection({ pending: true }), recoverPending: true },
    { legacy: previouslyArchived },
    { legacy: managedProjectChatsFixture(nearLimitChatCollection({ pending: true })), recoverPending: true },
  ];
  const messageContent = ({ status, requestSource, parentId, ...message }) => message;
  for (const { legacy, recoverPending } of fixtures) {
    validateStoredConversation(legacy);
    const migrated = normalize(legacy, { recoverPending });
    const legacyThreads = legacy.schemaVersion === 1 ? [legacy] : legacy.threads;
    assert.equal(migrated.threads.length, legacyThreads.length);
    if (legacy.schemaVersion !== 1) assert.equal(migrated.activeThreadId, legacy.activeThreadId);
    for (const [index, thread] of migrated.threads.entries()) {
      assert.deepEqual(thread.messages.map(messageContent), legacyThreads[index].messages.map(messageContent));
      for (const [messageIndex, message] of thread.messages.entries()) {
        assert.equal(message.status, recoverPending && legacyThreads[index].messages[messageIndex].status === "pending"
          ? "error" : legacyThreads[index].messages[messageIndex].status || "complete");
      }
      assert.equal(thread.draft, legacyThreads[index].draft);
      if (legacy.schemaVersion !== 1) {
        assert.equal(thread.id, legacyThreads[index].id);
        assert.equal(thread.title, legacyThreads[index].title);
      }
      assert.equal(Object.hasOwn(thread, "pinned"), false);
      assert.equal(Object.hasOwn(thread, "archived"), false);
      if (legacy.schemaVersion === 3) {
        assert.equal(thread.titleMode, legacyThreads[index].titleMode);
        assert.deepEqual(thread.messages.map(message => message.requestSource), legacyThreads[index].messages.map(message => message.requestSource));
      }
      thread.titleMode = "manual";
      for (const message of thread.messages) if (message.role === "user") message.requestSource = "review";
    }
    assert.equal(migrated.schemaVersion, 6);
    validateStoredConversation(migrated);
    const data = unifiedProjectsFixture();
    data.draftConversation = normalize(null);
    data.miniProjects.blink.conversation = migrated;
    service.writeAccountWorkspace(context, "files", { baseRevision: revision++, expectedAccountKey: context.accountKey, data });
    const stored = service.readAccountWorkspace(context).documents.files;
    assert.equal(stored.revision, revision);
    assert.deepEqual(stored.data, data);
  }

  const full = service.readAccountWorkspace(context).documents.files;
  const tooLarge = structuredClone(full.data);
  tooLarge.files["blink.c"] = "x".repeat(ACCOUNT_WORKSPACE_MAX_BYTES.files - Buffer.byteLength(JSON.stringify(tooLarge)) + 32);
  assert.ok(Buffer.byteLength(JSON.stringify(tooLarge)) > ACCOUNT_WORKSPACE_MAX_BYTES.files);
  assert.throws(() => service.writeAccountWorkspace(context, "files", {
    baseRevision: full.revision, expectedAccountKey: context.accountKey, data: tooLarge,
  }), error => error.status === 413 && error.code === "account_data_too_large");
  assert.deepEqual(service.readAccountWorkspace(context).documents.files, full, "the absolute workspace limit still rejects the whole write atomically");
});

test("current chats save titles and review sources atomically without retired management flags", async (t) => {
  const { service, oauthClient } = makeService(); t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "simplified-chats", sub: "simplified-chat-account", email: "simplified@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const data = unifiedProjectsFixture();
  data.draftConversation = currentProjectChatsFixture();
  data.miniProjects.blink.conversation = currentProjectChatsFixture();
  const empty = data.miniProjects.blink.conversation.threads[0];
  empty.title = "A deliberately named empty chat";
  empty.messages = [];
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data });
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, data);

  const changed = structuredClone(data);
  changed.miniProjects.blink.conversation = structuredClone(changed.draftConversation);
  changed.draftConversation = { schemaVersion: 4, activeThreadId: "empty", threads: [{
    id: "empty", title: "New chat", messages: [], draft: "", titleMode: "auto",
  }] };
  assert.throws(() => service.writeAccountWorkspace(context, "files", {
    baseRevision: 0, expectedAccountKey: context.accountKey, data: changed,
  }), error => error.code === "account_data_revision_conflict");
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, data);
  service.writeAccountWorkspace(context, "files", { baseRevision: 1, expectedAccountKey: context.accountKey, data: changed });
  const stored = service.readAccountWorkspace(context).documents.files;
  assert.equal(stored.revision, 2);
  assert.deepEqual(stored.data, changed);
  const thread = stored.data.miniProjects.blink.conversation.threads[0];
  assert.equal(thread.titleMode, "manual");
  assert.equal(thread.messages[0].requestSource, "review");
  assert.equal(Object.hasOwn(thread, "pinned"), false);
  assert.equal(Object.hasOwn(thread, "archived"), false);
});

test("current chat validation rejects retired flags and malformed title or request metadata atomically", async (t) => {
  const { service, oauthClient } = makeService(); t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "simplified-chat-limits", sub: "simplified-chat-limits-account", email: "simplified-limits@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const saved = unifiedProjectsFixture();
  saved.draftConversation = currentProjectChatsFixture();
  saved.miniProjects.blink.conversation = currentProjectChatsFixture();
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data: saved });
  const collection = currentProjectChatsFixture(), thread = collection.threads[0];
  const withThread = value => ({ ...collection, threads: [value, collection.threads[1]] });
  const withoutTitleMode = { ...thread }; delete withoutTitleMode.titleMode;
  const { schemaVersion, ...boundaryContent } = nearLimitConversation({ omitStatus: true });
  const contentOverflow = { ...thread, ...boundaryContent };
  contentOverflow.messages.at(-1).content += "x";
  const invalid = [
    withThread({ ...thread, pinned: false }), withThread({ ...thread, archived: false }),
    withThread(withoutTitleMode), withThread({ ...thread, titleMode: "custom" }),
    withThread({ ...thread, titleMode: null }), withThread({ ...thread, title: "я".repeat(129) }),
    withThread({ ...thread, requestSource: "review" }),
    withThread({ ...thread, messages: [{ ...thread.messages[0], requestSource: "generate" }] }),
    withThread({ ...thread, messages: [{ ...thread.messages[1], requestSource: "review" }] }),
    withThread(contentOverflow),
    { ...collection, archived: true },
  ];
  for (const conversation of invalid) for (const location of ["draft", "project"]) {
    const incoming = structuredClone(saved);
    if (location === "draft") incoming.draftConversation = conversation;
    else incoming.miniProjects.blink.conversation = conversation;
    incoming.files["blink.c"] = "An invalid chat must not write unrelated source changes.";
    assert.throws(() => service.writeAccountWorkspace(context, "files", {
      baseRevision: 1, expectedAccountKey: context.accountKey, data: incoming,
    }), error => error.status === 400 && error.code === "invalid_account_data");
    const stored = service.readAccountWorkspace(context).documents.files;
    assert.equal(stored.revision, 1);
    assert.deepEqual(stored.data, saved);
  }
});

test("cached chat clients cannot downgrade the simplified format at the latest workspace revision", async (t) => {
  const { service, oauthClient } = makeService(); t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "simplified-chat-upgrade", sub: "simplified-chat-upgrade-account", email: "simplified-upgrade@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const saved = unifiedProjectsFixture();
  saved.draftConversation = currentProjectChatsFixture();
  saved.miniProjects.blink.conversation = currentProjectChatsFixture();
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data: saved });
  for (const legacy of [managedProjectChatsFixture(), projectChatsFixture(), projectConversationFixture(), undefined]) {
    for (const location of ["draft", "project"]) {
      const incoming = structuredClone(saved);
      if (location === "draft") {
        if (legacy === undefined) delete incoming.draftConversation;
        else incoming.draftConversation = structuredClone(legacy);
      } else if (legacy === undefined) delete incoming.miniProjects.blink.conversation;
      else incoming.miniProjects.blink.conversation = structuredClone(legacy);
      incoming.files["blink.c"] = "The old client must not change code either.";
      assert.throws(() => service.writeAccountWorkspace(context, "files", {
        baseRevision: 1, expectedAccountKey: context.accountKey, data: incoming,
      }), error => error.status === 409 && error.code === "account_workspace_migration_required");
      const stored = service.readAccountWorkspace(context).documents.files;
      assert.equal(stored.revision, 1);
      assert.deepEqual(stored.data, saved);
    }
  }

  const added = structuredClone(saved), fresh = unifiedProjectsFixture();
  for (const [name, content] of Object.entries(fresh.files)) added.files[name.replace("blink", "new")] = content;
  added.miniProjects.new = { ...fresh.miniProjects.blink,
    files: { source: "new.c", guide: "new.md", specification: "new.yaml" },
    guides: { en: { fileName: "new.md", locale: "en" } }, conversation: managedProjectChatsFixture() };
  service.writeAccountWorkspace(context, "files", { baseRevision: 1, expectedAccountKey: context.accountKey, data: added });
  const deleted = structuredClone(added);
  delete deleted.miniProjects.blink;
  for (const name of ["blink.c", "blink.md", "blink.yaml"]) delete deleted.files[name];
  deleted.current = "new.c";
  service.writeAccountWorkspace(context, "files", { baseRevision: 2, expectedAccountKey: context.accountKey, data: deleted });
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, deleted);
});

test("draft branched chats transfer into a new project while retaining an empty current-format draft", async (t) => {
  const { normalize } = require("../public/avr-project-chat");
  const { service, oauthClient } = makeService(); t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "draft-chat-transfer", sub: "draft-chat-transfer-account", email: "draft-transfer@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const conversation = normalize(currentProjectChatsFixture());
  const thread = conversation.threads[0];
  thread.messages.push({ ...thread.messages[0], id: "alternate-question", content: "An alternate question.", parentId: null });
  thread.activeLeafId = "alternate-question";
  const initial = unifiedProjectsFixture();
  initial.files = {};
  initial.miniProjects = {};
  initial.current = null;
  initial.draftConversation = structuredClone(conversation);
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data: initial });

  const transferred = unifiedProjectsFixture();
  transferred.miniProjects.blink.conversation = structuredClone(conversation);
  transferred.draftConversation = normalize(null);
  service.writeAccountWorkspace(context, "files", { baseRevision: 1, expectedAccountKey: context.accountKey, data: transferred });
  const stored = service.readAccountWorkspace(context).documents.files;
  assert.equal(stored.revision, 2);
  assert.deepEqual(stored.data, transferred);
  assert.deepEqual(stored.data.miniProjects.blink.conversation, conversation, "all branch nodes, active leaves and other chats survive the move");
  assert.equal(stored.data.draftConversation.schemaVersion, 6);
  assert.ok(stored.data.draftConversation.threads.every(chat => chat.messages.length === 0 && chat.draft === ""));

  for (const location of ["draft", "project"]) for (const legacy of [currentProjectChatsFixture(), undefined]) {
    const incoming = structuredClone(transferred);
    const owner = location === "draft" ? incoming : incoming.miniProjects.blink;
    const field = location === "draft" ? "draftConversation" : "conversation";
    if (legacy === undefined) delete owner[field];
    else owner[field] = structuredClone(legacy);
    incoming.files["blink.c"] = "A cached client must not alter the transferred project.";
    assert.throws(() => service.writeAccountWorkspace(context, "files", {
      baseRevision: 2, expectedAccountKey: context.accountKey, data: incoming,
    }), error => error.status === 409 && error.code === "account_workspace_migration_required");
    assert.deepEqual(service.readAccountWorkspace(context).documents.files, stored);
  }
});

test("branched chats round-trip atomically and cached linear clients cannot overwrite them", async (t) => {
  const { normalize } = require("../public/avr-project-chat");
  const { service, oauthClient } = makeService(); t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "tree-chat", sub: "tree-chat-account", email: "tree@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const saved = unifiedProjectsFixture(), conversation = normalize(currentProjectChatsFixture());
  const thread = conversation.threads[0], originalQuestion = thread.messages[0];
  thread.messages.push({ ...originalQuestion, id: "edited-question", content: "An alternate question.", parentId: null });
  thread.activeLeafId = "edited-question";
  saved.draftConversation = structuredClone(conversation);
  saved.miniProjects.blink.conversation = structuredClone(conversation);
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data: saved });
  const stored = service.readAccountWorkspace(context).documents.files;
  assert.deepEqual(stored.data, saved);
  for (const damage of [
    tree => { tree.threads[0].messages[0].parentId = tree.threads[0].messages[0].id; },
    tree => { tree.threads[0].messages[0].parentId = "absent-parent"; },
    tree => { tree.threads[0].activeLeafId = "absent-branch"; },
  ]) {
    const incoming = structuredClone(saved);
    damage(incoming.miniProjects.blink.conversation);
    incoming.files["blink.c"] = "An invalid branch must not alter this program.";
    assert.throws(() => service.writeAccountWorkspace(context, "files", {
      baseRevision: 1, expectedAccountKey: context.accountKey, data: incoming,
    }), error => error.status === 400 && error.code === "invalid_account_data");
    assert.deepEqual(service.readAccountWorkspace(context).documents.files, stored);
  }
  for (const location of ["draft", "project"]) {
    for (const legacy of [currentProjectChatsFixture(), undefined]) {
      const incoming = structuredClone(saved);
      if (location === "draft") {
        if (legacy) incoming.draftConversation = legacy;
        else delete incoming.draftConversation;
      } else if (legacy) incoming.miniProjects.blink.conversation = legacy;
      else delete incoming.miniProjects.blink.conversation;
      incoming.files["blink.c"] = "A stale client must not write this source either.";
      assert.throws(() => service.writeAccountWorkspace(context, "files", {
        baseRevision: 1, expectedAccountKey: context.accountKey, data: incoming,
      }), error => error.status === 409 && error.code === "account_workspace_migration_required");
      assert.deepEqual(service.readAccountWorkspace(context).documents.files, stored);
    }
  }
});

test("cached unmanaged chat clients cannot strip saved chat management metadata", async (t) => {
  const { service, oauthClient } = makeService(); t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "managed-chat-upgrade", sub: "managed-chat-upgrade-account", email: "managed-upgrade@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const saved = unifiedProjectsFixture();
  saved.draftConversation = managedProjectChatsFixture();
  saved.miniProjects.blink.conversation = managedProjectChatsFixture();
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data: saved });
  for (const legacy of [projectChatsFixture(), projectConversationFixture(), undefined]) for (const location of ["draft", "project"]) {
    const incoming = structuredClone(saved);
    if (location === "draft") {
      if (legacy === undefined) delete incoming.draftConversation;
      else incoming.draftConversation = structuredClone(legacy);
    } else if (legacy === undefined) delete incoming.miniProjects.blink.conversation;
    else incoming.miniProjects.blink.conversation = structuredClone(legacy);
    incoming.files["blink.c"] = "The old tab must not write this unrelated file change either.";
    assert.throws(() => service.writeAccountWorkspace(context, "files", {
      baseRevision: 1, expectedAccountKey: context.accountKey, data: incoming,
    }), error => error.status === 409 && error.code === "account_workspace_migration_required" && /Refresh/.test(error.message));
    const stored = service.readAccountWorkspace(context).documents.files;
    assert.equal(stored.revision, 1);
    assert.deepEqual(stored.data, saved);
  }

  const added = structuredClone(saved), fresh = unifiedProjectsFixture();
  for (const [name, content] of Object.entries(fresh.files)) added.files[name.replace("blink", "new")] = content;
  added.miniProjects.new = { ...fresh.miniProjects.blink,
    files: { source: "new.c", guide: "new.md", specification: "new.yaml" },
    guides: { en: { fileName: "new.md", locale: "en" } }, conversation: projectChatsFixture() };
  service.writeAccountWorkspace(context, "files", { baseRevision: 1, expectedAccountKey: context.accountKey, data: added });
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, added);
  const deleted = structuredClone(added);
  delete deleted.miniProjects.blink;
  for (const name of ["blink.c", "blink.md", "blink.yaml"]) delete deleted.files[name];
  deleted.current = "new.c";
  service.writeAccountWorkspace(context, "files", { baseRevision: 2, expectedAccountKey: context.accountKey, data: deleted });
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, deleted);
});

test("unified projects save the full bundle under one revision and close legacy split writes", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "unified", sub: "unified-account", email: "unified@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  assert.equal(service.readAccountWorkspace(context).documents.files.schemaVersion, 3);
  const unified = unifiedProjectsFixture();
  const legacyFiles = structuredClone(unified);
  legacyFiles.schemaVersion = 2;
  delete legacyFiles.draftCanvas;
  const legacyInstruction = structuredClone(unified.draftCanvas);
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data: legacyFiles });
  service.writeAccountWorkspace(context, "instruction", { baseRevision: 0, expectedAccountKey: context.accountKey, data: legacyInstruction });
  assert.throws(() => service.writeAccountWorkspace(context, "files", {
    baseRevision: 1, expectedAccountKey: context.accountKey, data: unified,
  }), (error) => error.status === 409 && error.code === "account_data_revision_conflict");
  const latestLegacyInstruction = { ...legacyInstruction, markdown: "A newer draft from an older tab" };
  service.writeAccountWorkspace(context, "instruction", {
    baseRevision: 1, expectedAccountKey: context.accountKey, data: latestLegacyInstruction,
  });
  assert.throws(() => service.writeAccountWorkspace(context, "files", {
    baseRevision: 1, expectedAccountKey: context.accountKey, expectedLegacyInstructionRevision: 1, data: unified,
  }), (error) => error.status === 409 && error.code === "account_data_revision_conflict");
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, legacyFiles);
  assert.deepEqual(service.readAccountWorkspace(context).documents.instruction.data, latestLegacyInstruction);
  const oldInstructionRow = service.database.prepare("SELECT * FROM account_workspace_snapshots WHERE data_type = 'instruction'").get();
  const beforeCredits = service.database.prepare("SELECT grant_nano_usd, spent_nano_usd FROM google_accounts").all();
  const saved = service.writeAccountWorkspace(context, "files", {
    baseRevision: 1, expectedAccountKey: context.accountKey, expectedLegacyInstructionRevision: 2, data: unified,
  });
  assert.equal(saved.document.revision, 2);
  assert.equal(saved.document.schemaVersion, 3);
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, unified);
  assert.deepEqual(service.readAccountWorkspace(context).documents.instruction, {
    revision: 0, schemaVersion: 2, updatedAt: null, data: null,
  });
  assert.deepEqual(service.database.prepare("SELECT * FROM account_workspace_snapshots WHERE data_type = 'instruction'").get(), oldInstructionRow);
  assert.throws(() => service.writeAccountWorkspace(context, "instruction", {
    baseRevision: 1, expectedAccountKey: context.accountKey, data: legacyInstruction,
  }), (error) => error.status === 409 && error.code === "account_workspace_migration_required");
  assert.throws(() => service.writeAccountWorkspace(context, "files", {
    baseRevision: 2, expectedAccountKey: context.accountKey, data: legacyFiles,
  }), (error) => error.status === 409 && error.code === "account_data_schema_downgrade");
  assert.throws(() => service.writeAccountWorkspace(context, "files", {
    baseRevision: 1, expectedAccountKey: context.accountKey,
    data: { ...unified, draftCanvas: { ...unified.draftCanvas, markdown: "Stale draft" } },
  }), (error) => error.status === 409 && error.code === "account_data_revision_conflict");
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, unified);
  assert.deepEqual(service.database.prepare("SELECT grant_nano_usd, spent_nano_usd FROM google_accounts").all(), beforeCredits);
  assert.equal(service.writeAccountWorkspace(context, "files", {
    baseRevision: 2, expectedAccountKey: context.accountKey,
    expectedLegacyInstructionRevision: 0, data: unified,
  }).document.revision, 3, "A completed migration no longer depends on the inactive legacy row");
});

test("canonical project snapshots omit the retired group tree while legacy rows remain readable", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "groups-retired", sub: "groups-retired-account", email: "groups@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const oldSnapshot = unifiedProjectsFixture();
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data: oldSnapshot });
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, oldSnapshot);
  const canonical = structuredClone(oldSnapshot);
  delete canonical.fileGroups;
  service.writeAccountWorkspace(context, "files", { baseRevision: 1, expectedAccountKey: context.accountKey, data: canonical });
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, canonical);
  for (const fileGroups of [null, [], "invalid"]) assert.throws(() => service.writeAccountWorkspace(context, "files", {
    baseRevision: 2, expectedAccountKey: context.accountKey, data: { ...canonical, fileGroups },
  }), error => error.code === "invalid_account_data");
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, canonical);
});

test("invalid unified bundles cannot replace any part of the saved project workspace", async (t) => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "bundle-validation", sub: "bundle-validation-account", email: "bundles@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const unified = unifiedProjectsFixture();
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data: unified });
  const invalidChanges = [
    (data) => { delete data.draftCanvas; },
    (data) => { data.draftCanvas.schemaVersion = 1; },
    (data) => { data.draftCanvas.authorship.lines = []; },
    (data) => { delete data.miniProjects.blink.canvas; },
    (data) => { data.miniProjects.blink.canvas.annotations = [{ id: "invalid" }]; },
    (data) => { delete data.files["blink.yaml"]; },
    (data) => { data.miniProjects.copy = structuredClone(data.miniProjects.blink); },
    (data) => { data.miniProjects.blink.files.guide = "blink.c"; },
    (data) => { data.miniProjects.blink.files.unexpected = "blink.yaml"; },
    (data) => { data.miniProjects.blink.guides.en.fileName = "missing.md"; },
    (data) => { data.miniProjects.blink.selectedLocale = "ru"; },
    (data) => { data.current = "blink.yaml"; },
    (data) => { data.files["orphan.c"] = ""; data.current = "orphan.c"; },
  ];
  for (const change of invalidChanges) {
    const data = structuredClone(unified);
    change(data);
    assert.throws(() => service.writeAccountWorkspace(context, "files", {
      baseRevision: 1, expectedAccountKey: context.accountKey, data,
    }), (error) => error.status === 400 && error.code === "invalid_account_data");
    assert.equal(service.readAccountWorkspace(context).documents.files.revision, 1);
    assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, unified);
  }
  assert.throws(() => service.writeAccountWorkspace(context, "files", {
    baseRevision: 1, expectedAccountKey: context.accountKey,
    data: { ...unified, schemaVersion: "3" },
  }), (error) => error.code === "invalid_account_data_schema");
  for (const revision of [-1, 1.1, "0", null]) {
    assert.throws(() => service.writeAccountWorkspace(context, "files", {
      baseRevision: 1, expectedAccountKey: context.accountKey,
      expectedLegacyInstructionRevision: revision, data: unified,
    }), (error) => error.code === "invalid_account_revision");
  }
  // Legacy hidden, unclaimed files remain recoverable without becoming active.
  const withRecovery = structuredClone(unified);
  withRecovery.files["old-notes.md"] = "Unclaimed legacy text";
  withRecovery.current = null;
  withRecovery.miniProjects = {};
  service.writeAccountWorkspace(context, "files", { baseRevision: 1, expectedAccountKey: context.accountKey, data: withRecovery });
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, withRecovery);
});

test("schema-5 unified-storage migration preserves legacy bytes, sessions and credits", async (t) => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "uartdebug-projects-migration-"));
  const databasePath = path.join(temporaryDirectory, "ai-access.sqlite");
  const initial = makeService({ databasePath });
  const login = await signIn(initial.service, initial.oauthClient, { code: "unified-migration", sub: "unified-migration-account", email: "migration@example.com" });
  const context = initial.service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const legacy = unifiedProjectsFixture();
  legacy.schemaVersion = 2;
  delete legacy.draftCanvas;
  initial.service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data: legacy });
  initial.service.writeAccountWorkspace(context, "instruction", { baseRevision: 0, expectedAccountKey: context.accountKey, data: legacy.miniProjects.blink.canvas });
  const snapshots = initial.service.database.prepare("SELECT * FROM account_workspace_snapshots ORDER BY data_type").all();
  const sessions = initial.service.database.prepare("SELECT * FROM auth_sessions").all();
  const accounts = initial.service.database.prepare("SELECT * FROM google_accounts").all();
  removeReceiptSchema(initial.service.database);
  initial.service.database.exec("PRAGMA user_version = 5;");
  initial.service.close();
  const { service } = makeService({ databasePath });
  t.after(() => { service.close(); fs.rmSync(temporaryDirectory, { recursive: true, force: true }); });
  assert.equal(service.database.prepare("PRAGMA user_version").get().user_version, AI_ACCESS_SCHEMA_VERSION);
  assert.deepEqual(service.database.prepare("SELECT * FROM account_workspace_snapshots ORDER BY data_type").all(), snapshots);
  assert.deepEqual(service.database.prepare("SELECT * FROM auth_sessions").all(), sessions);
  assert.deepEqual(service.database.prepare("SELECT * FROM google_accounts").all(), accounts);
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, legacy);
  assert.equal(service.authenticateAccountRequest(request(login.cookie), new MockResponse()).accountKey, context.accountKey);
});

test("schema-2 migration preserves credits and legacy workspace bytes through profile reauthentication", async (t) => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "uartdebug-canvas-migration-"));
  const databasePath = path.join(temporaryDirectory, "ai-access.sqlite");
  const initial = makeService({ databasePath });
  const login = await signIn(initial.service, initial.oauthClient, {
    code: "legacy-workspace", sub: "legacy-workspace-account", email: "legacy@example.com",
  });
  const context = initial.service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const legacyInstruction = { schemaVersion: 1, revision: 7, markdown: "# Existing project\n", skillRefs: [] };
  initial.service.writeAccountWorkspace(context, "instruction", {
    baseRevision: 0, expectedAccountKey: context.accountKey, data: legacyInstruction,
  });
  removeReceiptSchema(initial.service.database);
  initial.service.database.exec("UPDATE google_accounts SET spent_nano_usd = 12345; UPDATE devices SET spent_nano_usd = 12345; ALTER TABLE google_accounts DROP COLUMN display_name_override; ALTER TABLE google_accounts DROP COLUMN display_name; PRAGMA user_version = 2;");
  const snapshot = initial.service.database.prepare("SELECT * FROM account_workspace_snapshots").get();
  const account = initial.service.database.prepare("SELECT * FROM google_accounts").get();
  initial.service.close();
  const { service: migrated, oauthClient } = makeService({ databasePath });
  t.after(() => { migrated.close(); fs.rmSync(temporaryDirectory, { recursive: true, force: true }); });
  assert.equal(migrated.database.prepare("PRAGMA user_version").get().user_version, AI_ACCESS_SCHEMA_VERSION);
  const expired = await migrated.getPublicStatus(request(login.cookie), new MockResponse());
  assert.equal(expired.authenticated, false);
  assert.deepEqual(migrated.database.prepare("SELECT * FROM account_workspace_snapshots").get(), snapshot);
  assert.deepEqual({ ...migrated.database.prepare("SELECT * FROM google_accounts").get() }, { ...account, display_name: "", display_name_override: "" });
  const renewed = await signIn(migrated, oauthClient, {
    cookie: login.cookie, code: "legacy-profile", sub: "legacy-workspace-account",
    email: "legacy@example.com", name: "Existing User",
  });
  const restoredContext = migrated.authenticateAccountRequest(request(renewed.cookie), new MockResponse());
  assert.equal(restoredContext.accountKey, context.accountKey);
  assert.deepEqual(migrated.readAccountWorkspace(restoredContext).documents.instruction.data, legacyInstruction);
  assert.deepEqual(migrated.database.prepare("SELECT * FROM account_workspace_snapshots").get(), snapshot);
  assert.deepEqual({ ...migrated.database.prepare("SELECT * FROM google_accounts").get() }, { ...account, display_name: "Existing User", display_name_override: "" });
});

test("schema-4 editable-name migration preserves active sessions, identity, workspace and credits", async (t) => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "uartdebug-editable-name-migration-"));
  const databasePath = path.join(temporaryDirectory, "ai-access.sqlite");
  const initial = makeService({ databasePath });
  const login = await signIn(initial.service, initial.oauthClient, {
    code: "schema-four-name", sub: "schema-four-account", email: "existing@example.com", name: "Google Name",
  });
  const context = initial.service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  initial.service.writeAccountWorkspace(context, "instruction", {
    baseRevision: 0, expectedAccountKey: context.accountKey,
    data: { schemaVersion: 2, revision: 1, markdown: "# Existing project", annotations: [] },
  });
  removeReceiptSchema(initial.service.database);
  initial.service.database.exec("UPDATE google_accounts SET spent_nano_usd = 4321; ALTER TABLE google_accounts DROP COLUMN display_name_override; PRAGMA user_version = 4;");
  const account = initial.service.database.prepare("SELECT * FROM google_accounts").get();
  const sessions = initial.service.database.prepare("SELECT * FROM auth_sessions").all();
  const snapshots = initial.service.database.prepare("SELECT * FROM account_workspace_snapshots").all();
  const devices = initial.service.database.prepare("SELECT * FROM devices").all();
  initial.service.close();
  const upgraded = makeService({ databasePath }).service;
  assert.equal(upgraded.database.prepare("PRAGMA user_version").get().user_version, AI_ACCESS_SCHEMA_VERSION);
  assert.deepEqual({ ...upgraded.database.prepare("SELECT * FROM google_accounts").get() }, { ...account, display_name_override: "" });
  assert.deepEqual(upgraded.database.prepare("SELECT * FROM auth_sessions").all(), sessions);
  assert.deepEqual(upgraded.database.prepare("SELECT * FROM account_workspace_snapshots").all(), snapshots);
  assert.deepEqual(upgraded.database.prepare("SELECT * FROM devices").all(), devices);
  assert.equal((await upgraded.getPublicStatus(request(login.cookie), new MockResponse())).authenticated, true);
  const upgradedContext = upgraded.authenticateAccountRequest(request(login.cookie), new MockResponse());
  assert.equal(upgradedContext.accountKey, context.accountKey);
  upgraded.updateAccountProfile(upgradedContext, { displayName: "Saved Name", expectedAccountKey: upgradedContext.accountKey });
  upgraded.close();
  const reopened = makeService({ databasePath }).service;
  t.after(() => { reopened.close(); fs.rmSync(temporaryDirectory, { recursive: true, force: true }); });
  assert.deepEqual((await reopened.getPublicStatus(request(login.cookie), new MockResponse())).user,
    { displayName: "Saved Name", emailMasked: "e***@e***.com" });
  assert.deepEqual(reopened.database.prepare("SELECT * FROM auth_sessions").all(), sessions);
  assert.deepEqual(reopened.database.prepare("SELECT * FROM account_workspace_snapshots").all(), snapshots);
  assert.equal(reopened.database.prepare("SELECT spent_nano_usd FROM google_accounts").get().spent_nano_usd, 4321);
});

test("schema-3 profile migration revokes old sessions once and retains account identity and workspace", async (t) => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "uartdebug-profile-migration-"));
  const databasePath = path.join(temporaryDirectory, "ai-access.sqlite");
  const initial = makeService({ databasePath });
  const login = await signIn(initial.service, initial.oauthClient, {
    code: "old-profile", sub: "existing-profile-account", email: "existing@example.com",
  });
  const context = initial.service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  initial.service.writeAccountWorkspace(context, "instruction", {
    baseRevision: 0, expectedAccountKey: context.accountKey,
    data: { schemaVersion: 2, revision: 1, markdown: "# Existing project\n", annotations: [] },
  });
  removeReceiptSchema(initial.service.database);
  initial.service.database.exec("UPDATE google_accounts SET spent_nano_usd = 4321; ALTER TABLE google_accounts DROP COLUMN display_name_override; ALTER TABLE google_accounts DROP COLUMN display_name; PRAGMA user_version = 3;");
  const account = initial.service.database.prepare("SELECT * FROM google_accounts").get();
  const snapshot = initial.service.database.prepare("SELECT * FROM account_workspace_snapshots").get();
  const links = initial.service.database.prepare("SELECT * FROM device_account_links").all();
  initial.service.close();
  const upgraded = makeService({ databasePath });
  assert.equal(upgraded.service.database.prepare("SELECT COUNT(*) AS n FROM auth_sessions").get().n, 0);
  assert.deepEqual({ ...upgraded.service.database.prepare("SELECT * FROM google_accounts").get() }, { ...account, display_name: "", display_name_override: "" });
  assert.deepEqual(upgraded.service.database.prepare("SELECT * FROM account_workspace_snapshots").get(), snapshot);
  assert.deepEqual(upgraded.service.database.prepare("SELECT * FROM device_account_links").all(), links);
  const renewed = await signIn(upgraded.service, upgraded.oauthClient, {
    cookie: login.cookie, code: "new-profile", sub: "existing-profile-account",
    email: "existing@example.com", name: "David Profile",
  });
  const renewedContext = upgraded.service.authenticateAccountRequest(request(renewed.cookie), new MockResponse());
  assert.equal(renewedContext.accountKey, context.accountKey);
  assert.equal(upgraded.service.database.prepare("SELECT COUNT(*) AS n FROM google_accounts").get().n, 1);
  upgraded.service.close();
  const reopened = makeService({ databasePath }).service;
  t.after(() => { reopened.close(); fs.rmSync(temporaryDirectory, { recursive: true, force: true }); });
  const status = await reopened.getPublicStatus(request(renewed.cookie), new MockResponse());
  assert.equal(status.authenticated, true);
  assert.equal(status.user.displayName, "David Profile");
  assert.deepEqual(reopened.database.prepare("SELECT * FROM account_workspace_snapshots").get(), snapshot);
});

test("unlimited account configuration rejects malformed options and missing or invalid private files", () => {
  for (const value of ["*", {}, null, ["*"], ["a".repeat(64)], ["x".repeat(42)], [123]]) {
    assert.throws(() => makeService({ unlimitedAccountHashes: value }), undefined, JSON.stringify(value));
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "uartdebug-unlimited-config-"));
  const configPath = path.join(directory, "accounts.json");
  try {
    assert.throws(() => makeService({environment: {AI_UNLIMITED_ACCOUNT_HASHES_FILE: configPath}}));
    for (const value of ["{", "null", '{"accounts":[]}', '["*"]']) {
      fs.writeFileSync(configPath, value);
      assert.throws(() => makeService({environment: {AI_UNLIMITED_ACCOUNT_HASHES_FILE: configPath}}), undefined, value);
    }
  } finally {
    if (fs.existsSync(configPath)) fs.unlinkSync(configPath);
    fs.rmdirSync(directory);
  }
});

test("private unlimited account configuration is loaded once and does not leak account hashes", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "uartdebug-unlimited-file-"));
  const configPath = path.join(directory, "accounts.json");
  const accountHash = unlimitedTestAccountHash("file-allowlisted");
  fs.writeFileSync(configPath, JSON.stringify([accountHash]));
  const {service, oauthClient} = makeService({
    freeDeviceGrantCredits: "0", environment: {AI_UNLIMITED_ACCOUNT_HASHES_FILE: configPath},
  });
  t.after(() => { service.close(); fs.unlinkSync(configPath); fs.rmdirSync(directory); });
  fs.writeFileSync(configPath, "[]");
  const login = await signIn(service, oauthClient, {code: "private-file", sub: "file-allowlisted", email: "private@example.com"});
  const status = await service.getPublicStatus(request(login.cookie), new MockResponse());
  assertUnlimitedQuota(status.quota);
  assert.equal(JSON.stringify(status).includes(accountHash), false);
  assert.equal(JSON.stringify(status).includes(configPath), false);
  const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse());
  await service.releaseAiRequest(context, {providerCalled: false});
});

test("unlimited zero-credit account keeps full response budgets and records actual usage without spending grants", async (t) => {
  const sub = "unlimited-zero-credit";
  const {service, oauthClient} = makeService({freeDeviceGrantCredits: "0", unlimitedAccountHashes: [unlimitedTestAccountHash(sub)]});
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, {code: "unlimited-zero", sub, email: "person@example.com"});
  const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse(), {requestId: "unlimited-budget"});
  const reserved = await service.reserveAiBudget(context, {model: "gpt-5.6-terra", inputTokens: 100, maxOutputTokens: 1000, minOutputTokens: 128});
  assert.equal(reserved.maxOutputTokens, 1000);
  assertUnlimitedQuota(reserved.quota);
  await service.markAiProviderStarted(context);
  const first = {responseId: "resp-unlimited-one", usage: {inputTokens: 100, outputTokens: 10}};
  const extended = await service.extendAiBudgetReservation(context, {
    model: "gpt-5.6-terra", additionalInputTokens: 50, additionalMaxOutputTokens: 2000,
    minAdditionalOutputTokens: 128, completedMetering: providerMetering([first]),
  });
  assert.equal(extended.additionalMaxOutputTokens, 2000);
  assertUnlimitedQuota(extended.quota);
  const metering = providerMetering([first, {responseId: "resp-unlimited-two", usage: {inputTokens: 50, outputTokens: 20}}]);
  const result = await service.recordAiUsage(context, {requestId: "unlimited-budget", ...metering});
  assert.equal(result.recorded, true);
  assert.equal(result.costNanoUsd, 660_000);
  assertUnlimitedQuota(result.quota);
  const duplicate = await service.recordAiUsage(context, {requestId: "unlimited-budget", ...metering});
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.recorded, false);
  assert.equal(service.database.prepare("SELECT COUNT(*) AS n FROM usage_ledger").get().n, 1);
  assert.equal(service.database.prepare("SELECT cost_nano_usd FROM usage_ledger").get().cost_nano_usd, 660_000);
  assert.equal(service.database.prepare("SELECT COUNT(*) AS n FROM inflight_requests").get().n, 0);
  assert.equal(service.database.prepare("SELECT SUM(spent_nano_usd) AS spent FROM devices").get().spent, 0);
  assert.equal(service.database.prepare("SELECT SUM(spent_nano_usd) AS spent FROM google_accounts").get().spent, 0);
});

test("unlimited status follows exactly the four account identities across devices and cannot be spoofed", async (t) => {
  const subjects = ["allowlisted-one", "allowlisted-two", "allowlisted-three", "allowlisted-four"];
  const {service, oauthClient} = makeService({freeDeviceGrantCredits: "0", unlimitedAccountHashes: subjects.map(unlimitedTestAccountHash)});
  t.after(() => service.close());
  let sharedCookie = "";
  for (const [index, sub] of subjects.entries()) {
    const login = await signIn(service, oauthClient, {cookie: sharedCookie, code: `listed-${index}`, sub, email: `person-${index}@example.com`});
    sharedCookie = login.cookie;
    const status = await service.getPublicStatus(request(login.cookie), new MockResponse());
    assertUnlimitedQuota(status.quota);
    const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse());
    assert.equal(context.accountHash, unlimitedTestAccountHash(sub));
    await service.releaseAiRequest(context, {providerCalled: false});
  }
  const ordinary = await signIn(service, oauthClient, {cookie: sharedCookie, code: "not-listed", sub: "ordinary-same-mask", email: "person-ordinary@example.com"});
  const ordinaryStatus = await service.getPublicStatus(request(ordinary.cookie), new MockResponse());
  assert.equal(ordinaryStatus.account.maskedEmail, "p***@e***.com");
  assert.equal(Object.hasOwn(ordinaryStatus.quota, "unlimited"), false);
  assert.equal(ordinaryStatus.quota.remaining, 0);
  const spoofed = {...request(ordinary.cookie, {"x-uartdebug-unlimited": "true"}), body: {quota: {unlimited: true}, accountHash: unlimitedTestAccountHash(subjects[0])}};
  await assert.rejects(service.authorizeAiRequest(spoofed, new MockResponse(), {unlimited: true}), error => error.code === "free_quota_exhausted");
  const otherDevice = await signIn(service, oauthClient, {code: "listed-new-device", sub: subjects[0], email: "person-0@example.com"});
  const newStatus = await service.getPublicStatus(request(otherDevice.cookie), new MockResponse());
  assertUnlimitedQuota(newStatus.quota);
  const newContext = await service.authorizeAiRequest(request(otherDevice.cookie), new MockResponse());
  assert.notEqual(newContext.deviceId, newContext.sourceDeviceId);
  await service.releaseAiRequest(newContext, {providerCalled: false});
  assert.equal(service.database.prepare("SELECT COUNT(*) AS n FROM google_accounts").get().n, 5);
});

test("unlimited credit policy preserves authentication, model and concurrent-request restrictions", async (t) => {
  const sub = "unlimited-guarded";
  const {service, oauthClient} = makeService({freeDeviceGrantCredits: "0", maxGlobalInFlight: 1, unlimitedAccountHashes: [unlimitedTestAccountHash(sub)]});
  t.after(() => service.close());
  await assert.rejects(service.authorizeAiRequest(request(), new MockResponse(), {unlimited: true}), error => error.code === "google_sign_in_required");
  const login = await signIn(service, oauthClient, {code: "guarded", sub, email: "guarded@example.com"});
  const secondDevice = await signIn(service, oauthClient, {code: "guarded-second", sub, email: "guarded@example.com"});
  const context = await service.authorizeAiRequest(request(login.cookie), new MockResponse());
  await assert.rejects(service.authorizeAiRequest(request(secondDevice.cookie), new MockResponse()), error => error.code === "ai_busy");
  await assert.rejects(service.reserveAiBudget(context, {model: "unpriced-model", inputTokens: 1, maxOutputTokens: 2, minOutputTokens: 1}), error => error.code === "model_price_unavailable");
  await assert.rejects(service.reserveAiBudget(context, {model: "gpt-5.6-terra", inputTokens: 1, maxOutputTokens: 1, minOutputTokens: 2}), error => error.code === "output_budget_invalid");
  await service.releaseAiRequest(context, {providerCalled: false});
});

test("account snapshots preserve response activity and reject cached format-five overwrites", async t => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "work-history", sub: "work-history-account", email: "work@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const { normalize } = require("../public/avr-project-chat");
  const data = unifiedProjectsFixture();
  data.draftConversation = normalize(null);
  data.miniProjects.blink.conversation = normalize({ schemaVersion: 1, draft: "Keep the draft", messages: [
    { id: "answer", role: "assistant", content: "Verified answer", createdAt: 100, status: "complete" },
  ] });
  const message = data.miniProjects.blink.conversation.threads[0].messages[0];
  message.work = { startedAt: 100, finishedAt: 300, events: [
    { id: "compile", text: "Compiled the project", at: 200, status: "complete" },
  ] };
  service.writeAccountWorkspace(context, "files", { baseRevision: 0, expectedAccountKey: context.accountKey, data });
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, data);
  const old = structuredClone(data);
  old.miniProjects.blink.conversation.schemaVersion = 5;
  delete old.miniProjects.blink.conversation.threads[0].messages[0].work;
  assert.throws(() => service.writeAccountWorkspace(context, "files", { baseRevision: 1, expectedAccountKey: context.accountKey, data: old }),
    error => error.code === "account_workspace_migration_required");
  const invalid = structuredClone(data);
  invalid.miniProjects.blink.conversation.threads[0].messages[0].work.finishedAt = null;
  assert.throws(() => service.writeAccountWorkspace(context, "files", { baseRevision: 1, expectedAccountKey: context.accountKey, data: invalid }));
  const stored = service.readAccountWorkspace(context).documents.files;
  assert.equal(stored.revision, 1);
  assert.deepEqual(stored.data, data);
});

test("account revisions reject cached clients that drop structured draft or project discussion", async t => {
  const { service, oauthClient } = makeService();
  t.after(() => service.close());
  const login = await signIn(service, oauthClient, { code: "task-discussion", sub: "task-discussion-account", email: "task@example.com" });
  const context = service.authenticateAccountRequest(request(login.cookie), new MockResponse());
  const data = unifiedProjectsFixture();
  const record = { id: "AI-1", kind: "question", anchor: { title: "", number: "", level: 0 },
    message: "Which pin?", options: ["PA3", "PA4"], answer: "PA4", choice: 1, submitted: false,
    chatOrigin: { threadId: "chat-1", messageId: "reply-1" } };
  data.draftCanvas.dialogue = [record];
  data.draftCanvas.modelYaml = "format: 2\n";
  data.miniProjects.blink.canvas.dialogue = [record];
  const save = (data, baseRevision) => service.writeAccountWorkspace(context, "files", { baseRevision, expectedAccountKey: context.accountKey, data });
  save(data, 0);
  const noModel = structuredClone(data);
  delete noModel.draftCanvas.modelYaml;
  assert.throws(() => save(noModel, 1), error => error.code === "account_workspace_migration_required");
  for (const scope of ["draft", "project"]) {
    const cached = structuredClone(data);
    delete (scope === "draft" ? cached.draftCanvas : cached.miniProjects.blink.canvas).dialogue;
    assert.throws(() => save(cached, 1), error => error.code === "account_workspace_migration_required");
    const unlinked = structuredClone(data);
    delete (scope === "draft" ? unlinked.draftCanvas : unlinked.miniProjects.blink.canvas).dialogue[0].chatOrigin;
    assert.throws(() => save(unlinked, 1), error => error.code === "account_workspace_migration_required");
  }
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, data);
  const updated = structuredClone(data);
  updated.draftCanvas.dialogue = [];
  updated.miniProjects.blink.canvas.dialogue[0].submitted = true;
  save(updated, 1);
  assert.deepEqual(service.readAccountWorkspace(context).documents.files.data, updated);
});

test("unlimited reservations and usage do not reduce a shared ordinary free-credit grant", async (t) => {
  for (const location of ["same-device", "shared-source-device"]) {
    await t.test(location, async (t) => {
      const sub = `unlimited-${location}`;
      const {service, oauthClient} = makeService({freeDeviceGrantCredits: "1", maxGlobalInFlight: 4, maxDeviceInFlight: 2, unlimitedAccountHashes: [unlimitedTestAccountHash(sub)]});
      t.after(() => service.close());
      let unlimited = await signIn(service, oauthClient, {code: "unlimited-source", sub, email: "unlimited@example.com"});
      let ordinary = await signIn(service, oauthClient, {cookie: unlimited.cookie, code: "ordinary-source", sub: "ordinary-shared-source", email: "ordinary@example.com"});
      if (location === "shared-source-device") {
        unlimited = await signIn(service, oauthClient, {code: "unlimited-moved", sub, email: "unlimited@example.com"});
        ordinary = await signIn(service, oauthClient, {code: "ordinary-moved", sub: "ordinary-shared-source", email: "ordinary@example.com"});
      }
      const freeContext = await service.authorizeAiRequest(request(unlimited.cookie), new MockResponse());
      await service.reserveAiBudget(freeContext, {model: "gpt-5.6-terra", inputTokens: 100, maxOutputTokens: 1000, minOutputTokens: 1000});
      const ordinaryStatus = await service.getPublicStatus(request(ordinary.cookie), new MockResponse());
      assert.equal(ordinaryStatus.quota.remaining, 1);
      assert.equal(ordinaryStatus.quota.reserved, 0);
      const limitedContext = await service.authorizeAiRequest(request(ordinary.cookie), new MockResponse());
      const limitedReservation = await service.reserveAiBudget(limitedContext, {model: "gpt-5.6-terra", inputTokens: 0, maxOutputTokens: 80, minOutputTokens: 80});
      assert.equal(limitedReservation.maxOutputTokens, 80);
      assert.equal(limitedReservation.quota.remaining, 0.04);
      await service.markAiProviderStarted(freeContext);
      await service.recordAiUsage(freeContext, {requestId: freeContext.requestId, provider: "openai", responseId: `resp-${location}`, model: "gpt-5.6-terra", usage: {inputTokens: 100, outputTokens: 50}});
      const statusAfter = await service.getPublicStatus(request(ordinary.cookie), new MockResponse());
      assert.equal(statusAfter.quota.remaining, 0.04);
      assert.equal(statusAfter.quota.spent, 0);
      assert.equal(statusAfter.quota.reserved, 0.96);
      await service.releaseAiRequest(limitedContext, {providerCalled: false});
      const remaining = await service.getPublicStatus(request(ordinary.cookie), new MockResponse());
      assert.equal(remaining.quota.remaining, 1);
      assert.equal(service.database.prepare("SELECT SUM(spent_nano_usd) AS spent FROM devices").get().spent, 0);
      assert.equal(service.database.prepare("SELECT SUM(spent_nano_usd) AS spent FROM google_accounts").get().spent, 0);
    });
  }
});
