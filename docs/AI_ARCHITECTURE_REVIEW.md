# AI request architecture review

Reviewed on 1 December 2026 against the published UARTDebug request pipeline and a UART project scenario.

## Findings and implementation

| Finding | Resulting behavior |
| --- | --- |
| Later documentation requests stayed in the full project phase after the first research handoff. | Every documentation wave returns to the research phase. The server reserves room for the final response, checksums and repairs within the existing overall call limit. |
| Tool schemas changed with the remaining lookup budget and tools disappeared during repairs. | Tool definitions and their order stay stable within project work. `allowed_tools` controls availability. The dispatcher independently enforces phase and remaining-budget permissions. Corrected C can still request exact checksums. |
| Search results repeatedly carried large overlapping candidate text. | Search presents short excerpts and source pointers. Identical text already shown in the same turn is referenced once. Full authoritative reads and their continuations remain available. Earlier model input is append-only. |
| The next user message lost previously read reference material. | Successful assistant responses retain bounded source pointers on their own conversation branch. The next technical request re-reads matching pinned sources after checking the materials revision, specification hash, MCU, package, source hash and selector. |
| A short workspace question still included complete C, Description and information-model contents. | Workspace discovery uses project metadata. A read-only context tool supplies requested content. Entering project work supplies the remaining normalized project contents once, with explicit pointers to files already read in the same turn. |
| A failed stream could discard confirmed usage from earlier calls in the same request. | SQLite records each normalized provider receipt before the next step. The journal is idempotent by provider response ID. Confirmed partial usage and the unknown final operation remain distinguishable after restart. |
| An active long response could outlive its five-minute reservation. | The provider-call lease covers its bounded runtime and is renewed at actual completed steps. Stale reservations still expire. |

The application owns project revisions, source files, the hidden information model and branch selection. Domain validation and compilation determine which generated changes can be applied. Repository rules and technical reference text carry their existing applicability and provenance.

## Practices verified against other implementations

OpenAI recommends stable tool definitions and an append-only request history. Its API supports restricting callable tools through `allowed_tools`, and cache diagnostics identify changes in tools, formats and history. UARTDebug now uses stable project tool schemas, including during a repair. Dynamic question-ID constraints remain in the response schema because they prevent invalid acknowledgements. [OpenAI prefix guidance](https://developers.openai.com/api/docs/guides/keep-prefix-unchanged), [function calling](https://developers.openai.com/api/docs/guides/function-calling), [cache diagnostics](https://developers.openai.com/api/docs/guides/prompt-caching/diagnostics).

Aider selects relevant repository information under a context budget and lets the model request specific files. Its editing documentation describes the cost of returning whole files and the use of targeted edits. UARTDebug applies selective retrieval to reference searches and lazy workspace reads. Generated C and model artifacts pass independent validation and compilation. [Aider repository map](https://aider.chat/docs/repomap.html), [edit formats](https://aider.chat/docs/more/edit-formats.html).

Codex applies a model-context budget to tool output while retaining the original result for its execution and logging paths. UARTDebug similarly keeps complete pinned source responses in the application and supplies a smaller candidate view for searches. Full reads retain exact source ranges and continuation IDs. [Codex tool-result context](https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/context.rs).

The OpenAI Agents SDK retains individual request-usage entries and records input, cached-input, cache-write, output and reasoning categories. UARTDebug uses the same accounting granularity through a durable journal in its existing service. A reservation is recorded separately from provider-reported usage. [Agents SDK usage](https://openai.github.io/openai-agents-python/usage/).

OpenAI conversation-state guidance requires preserving provider output items for manual reasoning continuations. UARTDebug preserves those items within each technical turn. Between user turns it carries verified source pointers and the selected chat ancestry. This bounded reference state is separate from the provider's internal reasoning state. [Conversation state](https://developers.openai.com/api/docs/guides/conversation-state).

## Validation and limits

Regression checks cover multiple research handoffs, stable tool schemas, denied out-of-phase actions, authoritative repairs with source hashing, search-excerpt completeness, stale source hashes/selectors, specification edits, selected branches, reloads, per-response usage checkpoints, restart, duplicate receipts and concurrent expiry.

Request-size comparisons use the same pinned reference texts and deterministic provider responses. They measure serialized request bytes and repeated content. Provider cache hits and actual monetary savings require provider-reported usage from real subsequent requests.

Reference metadata is optional within conversation schema 6. Older open browser clients can discard these hints while preserving messages and branches. The durable usage journal raises the account database schema to 7, which the deployment rollback guard checks before activating an older backend.

Historical failed requests that lack provider receipts retain their unknown usage state. The new journal records evidence available from subsequent calls.
