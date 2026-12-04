# AI access and credits

This document is the design contract for Google sign-in, account-scoped AVR
workspace synchronization, best-effort device identity, free AI access, and a
possible future paid-credit system. It separates what can be enforced by the
service from assumptions that still need product, legal, and payment-provider
decisions.

## Identity model

AI access has two independent identities:

- **Google account:** the server validates Google's OpenID Connect issuer and
  identifies the account by the verified `sub` claim. Email is masked display
  metadata, not a stable key.
- **Browser installation:** the backend creates a random internal device record
  when Google sign-in begins and binds it to a signed `Secure`, `HttpOnly`,
  `SameSite=Lax` cookie. Frontend JavaScript never receives or persists a device
  bearer secret. The normal browser path stores only the internal device ID. If
  a compatible non-browser client supplies an installation alias, the database
  stores only its HMAC-derived value, never the raw secret. Cookie signatures
  and alias derivation use the server's persistent `AI_IDENTITY_SECRET`.

In this project, “device” always means this best-effort browser installation.
It does not mean a physical computer, phone, serial adapter, CPU ID, advertising
ID, or hardware fingerprint. Different browsers and browser profiles on one
computer are different installations. Clearing site data, private browsing,
restoring an old profile, or reinstalling the browser can change the identity.

This deliberately avoids invasive fingerprinting. Browser fingerprinting still
cannot prove hardware uniqueness and creates privacy, consent, false-positive,
and long-term compatibility problems.

For signed-in metered requests, OpenAI receives a random pseudonymous internal
installation identifier in `safety_identifier`. It does not receive the device
cookie, Google account identifier, or email address through this field.

## Google sign-in flow

The backend owns the OAuth 2.0 / OpenID Connect authorization-code flow:

1. The browser asks `/api/avr/ai/auth/google/start` to begin sign-in.
2. The backend creates short-lived `state`, nonce, and PKCE values, then redirects
   to Google.
3. Google redirects only to
   `https://uartdebug.com/api/avr/ai/auth/google/callback`.
4. The backend validates the state, nonce, initiating-device cookie, issuer,
   audience, signature, and token lifetime, then upserts the account by Google's
   `sub` claim.
5. The backend creates its own opaque session. Google access and ID
   tokens are never put in `localStorage` or exposed to frontend JavaScript.
6. The browser reads current access state through
   `/api/avr/ai/auth/session` and signs out through
   `/api/avr/ai/auth/logout`.

The requested scopes are `openid`, `email`, and `profile`. The verified ID token's
optional `name` claim supplies the default account display name; a missing name does not
block sign-in. Google may ask existing users to approve the additional profile
scope on their next sign-in. The browser must not send a Google ID token directly
as a substitute for the server callback flow.

Signed-in users can edit their display name in the Account dialog. A same-origin
JSON `PATCH /api/avr/ai/account/profile` with
`{ "displayName": "Name", "expectedAccountKey": "..." }` stores an account-wide
override and returns the account key, effective name and masked email.
The signed device cookie and opaque session select the account; the client cannot
choose an account ID. The session response includes the same opaque `accountKey`
used by workspace synchronization, or `null` when signed out. A profile form
captures this key when opened and sends it with its save. Missing or malformed
keys are rejected; an account switch returns `account_profile_account_mismatch`
without editing the newly signed-in account. Profile edits require no AI call
and spend no credits.
Names are trimmed, normalized to NFC and limited to 80 Unicode code points.
Control characters, line breaks, invalid Unicode and invisible directional
controls are rejected; multilingual names and joining characters are supported.
A blank name clears the override and restores the verified Google name. Later
Google sign-ins update the fallback name while preserving the user's override.
Profile and workspace writes share the existing account-save rate limit; the
profile request body has a separate 4 KiB limit.

### Google Cloud configuration

Before enabling required sign-in in production:

1. Create or select a Google Cloud project.
2. Configure the OAuth consent screen/Google Auth Platform branding, audience,
   contact information, and the minimum scopes listed above.
3. Create an OAuth client with application type **Web application**.
4. Add exactly this authorized redirect URI:
   `https://uartdebug.com/api/avr/ai/auth/google/callback`.
5. Configure the authorized domain and publish the production consent screen
   when testing mode is no longer appropriate. Google may also require verified
   homepage, privacy-policy, and terms links.
6. Put the client ID and client secret into the protected server credential
   files described in [`backend/AI-SETUP.md`](../backend/AI-SETUP.md). Do not add
   them to GitHub Actions, source files, browser code, or an `Environment=` line.
7. Test sign-in and sign-out with optional Google mode. Require sign-in only
   after the callback, session restoration, failure states, and privacy notice
   have been verified in production.

Google's console labels can change; the security properties above are the
configuration requirements, regardless of where Google places them in its UI.

## Account-scoped project storage

Google sign-in provides the account boundary for optional server-side
continuity. The current browser synchronizes one complete schema-3 project
snapshot through the existing account route named `files`. It includes C source,
hidden resource YAML, descriptions and translations, assets, logical filenames,
groups, selection and project metadata. Each project keeps its own schema-2
canvas with requirements, language, MCU/package, structured chat questions and answers, and
authorship. The unfinished `draftCanvas` is stored in this same snapshot.

Older `files` schema-2 and standalone `instruction` records are migration input.
Existing project canvases, including explicitly empty ones, are preserved. Only
the formerly active legacy project lacking a canvas may inherit the old shared
instruction. The initial consolidated save checks the file revision and the
last-read `expectedLegacyInstructionRevision` in the same transaction, so an old
tab cannot change the instruction between read and migration unnoticed. Once
schema 3 is saved, older file schemas and separate instruction writes are
rejected. Legacy instruction and chat records remain available for recovery;
the current browser does not synchronize them or use chat history as AI context.

The server derives the account from the authenticated session. A client-supplied
account ID must never select another account's data. Without Google sign-in,
the project workspace remains browser-local in a single `localStorage` envelope
for unsigned and offline use. Interface preferences and Web
Serial traffic remain excluded from account synchronization.

Account documents are bounded before storage. The entire project snapshot ceiling is
4 MiB, with at most 256 files, 256 file groups and 128 mini-project records.
Each canvas keeps its text/annotation validation limits, including at most 128 KiB
of requirements text and 100 annotations. Legacy standalone instruction records
retain their 256 KiB ceiling. Preserved legacy chat snapshots keep
their 1 MiB aggregate ceiling, up to 100 chats and 128 KiB per message.
The AI request path validates canvas and project fields independently.

Each successful write advances its document's server revision and must use the
revision last read by that client. A stale revision is a conflict, not permission
to overwrite. Every write also echoes the last-read pseudonymous `accountKey`;
a mismatch with the authenticated session is rejected before persistence so a
stale tab cannot cross an account switch. This is optimistic concurrency, not
real-time merging of simultaneous edits.

Before replacing a browser-local document with a cloud copy, the client keeps a
bounded local recovery snapshot for the complete project workspace. An account
transition must be recorded durably before local documents are replaced; if
browser storage rejects that marker or a recovery copy, synchronization pauses
without uploading the previous account's data.

Synchronization is a Uart Debug storage operation. It does not send workspace
or canvas content to Google or OpenAI. Google receives only OAuth/OIDC traffic.
When the user explicitly processes the canvas, OpenAI receives the current
requirements, questions and answers, selected hardware, and any current project
C, YAML and guide. Local recipes and device facts are selected by the backend.
For missing facts the backend may retrieve an allowed public Microchip HTML
section; these requests do not send the canvas or account data to Microchip.
Sign-out prevents later authenticated synchronization but does not itself delete
the account's existing server copy.

## Free-access rule

The provisional nominal grant is 500 AI Credits, representing USD 0.50 of
catalogued provider cost. This is a starting hypothesis selected so a typical
reference-loaded project request can clear the minimum reservation, not a user
promise. Revisit it using measured median and p95 request costs before
advertising a fixed quota.

Grant and spend counters are tracked independently for the Google account and
browser installation. An account's first installation becomes its immutable
free-grant source, and a newly observed account receives no more than that
source installation's remaining free value at first link. Available free value
is always the lowest of the account, current installation, and source
installation remainders. Every reservation and successful charge applies to all
three, counting the installation only once when current and source are the same.
Consequently, several accounts linked before the first request still share one
source pool after they move to other installations; pre-linking accounts cannot
clone the grant. Signing into a new Google account in an exhausted browser
installation gives that account a permanent zero grant. Using an exhausted
account in a new browser installation does not create another account grant
either. Accounts that genuinely share one browser profile also share this
restriction; support needs a manual, auditable adjustment path for false
positives.

One chat turn can include several provider calls. Simple workspace questions use a short prompt. Project work receives the pinned project rules. A documentation step can request several independent sources at once. While gathering evidence, the service uses a shorter set of instructions and restores the project rules before accepting project changes. A topic from the UartDebug3 index can be read directly by ID, or a caller can request its exact Markdown heading or YAML field.

All grant, reservation, and charge decisions are transactional in SQLite. The
service obtains the request's input size from OpenAI's input-token endpoint,
reserves its exact catalogued input cost plus an affordable output allowance,
and sends that allowance as `max_output_tokens`. It then reconciles against the
provider-reported usage. Failures known to occur before the provider call and
explicit provider 4xx rejections release the reservation; a timeout, transport
failure, or ambiguous server result after provider dispatch retains it in
`needs_reconciliation` for an operator instead of risking free spend. The same
opaque internal request ID is stored with the reservation and sent as OpenAI
request metadata so an operator can correlate the two sides without sending an
account, email address, device cookie, or prompt in that metadata. The
append-only usage ledger is the audit trail, and account and installation
counters are updated in the same transaction.

For a cost investigation, filter the SQLite view `ai_request_usage` by account
and request. It reports one row per settled or provider-started request.
`confirmed_cost_nano_usd` includes only measured usage. For an interrupted
request, `remaining_hold_nano_usd` is the portion of the reservation above
that measured amount. The full hold stays in the credit budget until settlement
or reconciliation. If a settled request also has an unresolved reservation,
the report shows its charge once. The `reservation_state` and the full
additional hold remain visible because the charge has already been debited.
`provider_usage_receipts` gives the ordered provider calls
with their individual token counts and prices. Receipts contain no prompt or
response text. Historical unresolved requests without receipts have null usage.

This control raises the cost of casual abuse but cannot guarantee one grant per
human or physical device. Stronger signals such as coarse IP velocity, CAPTCHA,
account age/risk, and manual review may be added later, subject to a documented
privacy and retention decision.

## AI Credits and provider-cost accounting

An **AI Credit** is a provider-cost unit, not one model token:

```text
1 AI Credit = USD 0.001 of catalogued provider cost
1 USD       = 1,000,000,000 nanoUSD
1 AI Credit = 1,000,000 nanoUSD
```

Balances, reservations, charges, and price calculations use integers in nanoUSD;
floating-point currency arithmetic is not allowed. The UI may display the
nanoUSD balance as AI Credits, but the integer ledger remains authoritative.

The current `gpt-6.1-sol` catalog (`2026-10-14`) is:

| Usage category | Standard, up to 272,000 input tokens | Long context, over 272,000 input tokens |
| --- | ---: | ---: |
| Input | 2,000 | 4,000 |
| Cached input | 100 | 200 |
| Cache write | 2,500 | 5,000 |
| Output | 10,000 | 15,000 |

At the standard tier, the catalogued cost is:

```text
input tokens       * 2,000
+ cached tokens    *   100
+ cache-write      * 2,500
+ output tokens    * 10,000
= provider-cost nanoUSD
```

The standard tier applies when `inputTokens` is at most 272,000. If it is
greater than 272,000, the long-context rates apply to the entire response. The
ledger records the selected tier as well as the catalog version.

Every ledger entry records the model and immutable price-catalog version used
for the calculation. `AI_PRICE_CATALOG_VERSION=2026-10-14` selects the current
catalog. A pricing change creates a new version; historical entries are never
recalculated. Provider invoices remain the final reconciliation source because
API usage fields and prices can change. The `2026-08-24` Terra catalog remains
available for historical records; existing balances and ledger entries are not rewritten.

## Proposed 2:1:1 token fund

The concrete proposed purchase/subscription lifecycle and spending controls are
described in [PAYMENTS_DESIGN.md](PAYMENTS_DESIGN.md). That proposal does not enable
payments or change the current free-access policy.

If paid access is introduced, split **net receipts** into four equal shares:

- two shares (50%) fund the buyer's paid AI balance;
- one share (25%) funds free-access usage;
- one share (25%) is Uart Debug's gross contribution for operation and development.

For example, USD 10.00 of net receipts creates up to 5,000 paid AI Credits,
allocates USD 2.50 to the free-access reserve, and allocates USD 2.50 to Uart
Debug. “Net receipts” means money actually settled after indirect tax,
payment-platform fees, refunds, disputes, and chargebacks. It is not the checkout
headline price.

This ratio should be stored as a versioned commercial policy, not embedded in
usage code. Purchased credits and promotional/free credits need separate ledger
buckets so refunds, expiry rules, and financial reporting do not silently mix
them. The service should spend promotional value first only if the published
terms explicitly say so.

Paid purchases are intentionally deferred. Do not accept money or promise a
cash-equivalent balance until the payment provider, merchant of record, tax and
currency handling, refund/chargeback policy, credit expiry, regional eligibility,
consumer terms, privacy notice, and accounting treatment have been decided and
reviewed. AI Credits must not be transferable, withdrawable, or represented as
cryptocurrency.

## Stored data and operational controls

The access database belongs at
`/var/lib/uartdebug-ai/data/ai-access.sqlite`, outside versioned releases. It may
contain HMAC-derived Google account IDs, Google profile names and user-edited display names, masked emails,
installation HMACs, sessions, grants, reservations, ledger rows, retained legacy chat
history, the latest complete project snapshot, and legacy standalone canvas
records retained for migration/recovery.
It must not contain the Google client secret, Google tokens that are no longer
needed, raw installation tokens, or the OpenAI API key.

The systemd service grants write access only to the documentation-cache and data directories.
OAuth credentials and the identity/session secrets are root-owned systemd
credentials. Database backups are sensitive and need the same access controls,
retention rules, encryption, and restore tests as the live database. SQLite schema
4 adds Google profile names to the canvas-capable storage. Its migration expires
existing sessions for accounts without a stored name, prompting one new sign-in
with the profile scope. Account IDs, workspace snapshots, grants and usage remain
intact; restarting schema-4 or later code does not repeat the session reset.
Schema 5 adds the optional display-name override without expiring current
sessions or changing account IDs, workspace snapshots, grants or usage. Rollback to
older code requires its matching verified database backup.
Schema 6 marks support for the unified project snapshot without rewriting legacy
rows or expiring sessions. The browser consolidates them on its next account
sync; the first write checks both legacy revisions. Deployment creates a verified
database backup before activation, and the rollback guard refuses schema-5 code
against the schema-6 database.
Schema 7 adds the provider receipt journal and preserves existing ledger rows,
reservations and balances. The deployment guard requires the matching verified
backup to restore a release that only supports schema 6.
Project chat format versions are also checked independently of the database
schema. Once a saved draft or project uses activity-enabled chat format 6, rollback
requires both frontend and backend readers that declare support for that format;
an older release requires its matching verified database backup. Format 5 remains
readable and is upgraded without dropping its branches, messages or drafts. Activity
records and timings share the atomic project snapshot; they never enter the model's
conversation input. Cached older clients cannot replace a format-6 chat with format 5.

There is currently no self-service account-data export or deletion UI. Signing
out, clearing browser storage, or revoking the OAuth connection does not delete
the synchronized SQLite records; requests are handled through the contact route
published in the privacy notice.

See [`PRODUCT_LIMITATIONS.md`](PRODUCT_LIMITATIONS.md) for guarantees this design
cannot provide and decisions that still block paid access.

## Primary references

- [Google OAuth 2.0 for web-server applications](https://developers.google.com/identity/protocols/oauth2/web-server)
- [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
- [Google ID-token verification](https://developers.google.com/identity/sign-in/web/backend-auth)
- [OpenAI Responses input-token counting](https://developers.openai.com/api/reference/typescript/resources/responses/subresources/input_tokens)
- [OpenAI GPT-6.1 Sol model and pricing](https://developers.openai.com/api/docs/models/gpt-6.1-sol)
