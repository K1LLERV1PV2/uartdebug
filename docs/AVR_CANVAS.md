# AVR project workspace

UARTDebug targets desktop and laptop browsers. The desktop workspace has four panes: Chat, Project Specification, C Code, and Code Description, in that order. The first visit has no selected project or automatic main.c. New project creates an empty draft.

The Projects card sits immediately after the connection panel and opens the project list, creation, import, export and file actions. It shows the active project's name. The Notifications card shows the latest notification and opens its history. Chat has a shared inner frame around the title and conversation or chat history. The composer sits below the frame. Chat actions use the same capsule as the other workspace panes.

For desktop browser windows narrower than 900 CSS pixels, the connection panel occupies the first header row and the three equally sized action cards share the next row. This keeps their inner padding and labels readable at the cost of one additional header row. Compact mode uses a 64-pixel frame per row; collapsing hides both rows without a remaining row gap.

## Quoting a workspace fragment in chat

The shared annotation component lets the user select text in Specification, Code,
Description, chat messages or a project/notification dialog and choose **Add to
chat**. `Ctrl+Shift+Enter` (or `Cmd+Shift+Enter`) adds a valid selection without
changing its source. Account fields, the composer and other private inputs are
excluded. CodeMirror selections carry file and line information; native rendered
text keeps a quoted snapshot. The specification remains a read-only reader.

Each quote becomes a removable composer card with its source and optional
multiline comment. The main message stays below the cards. Quotes do not send an
AI request until the user submits. Source buttons reopen the matching source in
the current project; an unavailable or changed fragment is explained rather than
silently substituted. A UART source points out that its original session remains
in the other tab instead of opening an empty terminal in place of the chat.

The existing synchronized conversation `draft` string stores an optional versioned
annotation envelope, so quotes, comments and the main message share one atomic
project save. No parallel local-storage draft, legacy canvas annotation, backend
format or synchronization path is introduced. Chat history decodes a readable
preview. On submission the envelope is converted into ordinary source-labelled
Markdown quotations and comments. Neither its JSON nor duplicate metadata enters
model context. The exact quote remains saved in the user message even if a file
later changes. Source snapshots use literal fenced blocks so indentation, line
breaks, Markdown markers and SVG source remain text after sending. A fence is
longer than any backtick sequence inside its snapshot. Existing retry, editing, branching and export operate on this
ordinary message content.

Limits are eight quotes, 4 KiB per snapshot, 2 KiB per comment, 10 KiB of combined
annotation metadata/content and the existing 16 KiB total draft/message ceiling.
Oversized additions are rejected with an explanation, preserving the prior draft.
The user can remove a card to free space.

UART TxD/RxD logs stay selectable and scrollable after disconnection while
connection-dependent controls remain locked. Adding a log quote opens a new AVR
tab from the explicit click, preserving the original UART connection and output.
A five-minute, one-use nonce in that new tab's `sessionStorage` transfers the quote;
the opener is removed. The quote is appended after account hydration to the
existing chat draft and never submitted automatically. Blocked popups are
reported without navigating the UART tab away.

## Canonical project structure

The private Sergey-Bulanov/UartDebug3 repository defines project rules and technical knowledge. Its tracked files remain unchanged on the server. New projects use a common stem of Latin letters, digits and underscores.

- Name.md: read-only project specification in the browser.
- Name.c: C source.
- Name.yaml: internal information model.
- Name.Description.md: project description, when present.

Internal YAML and AI files stay out of the user file list and code editor. They remain available to AI, import and account synchronization. Logical project filenames are separate from storage keys so independent projects can use the same names. A complete `Name.1.md`, `Name.1.yaml`, `Name.1.c` group survives ZIP import, account storage and ZIP export as reference data. Switching to that group is a repository workflow outside the current UI. Existing projects keep their file contract.

## Chat and project actions

The workspace sends natural-language requests to `POST /api/avr/ai/chat`, with the current specification, selected target, relevant project artifacts and bounded conversation history. The assistant chooses whether to answer, edit requirements, generate code or describe the current program. No operation selector is required.

| Chat action | Result | Allowed output |
| --- | --- | --- |
| reply | Conversation answer or question | Message only; no artifact changes |
| clarify | Specification, clarification or technical proposal | Complete specification, question records and an optional hidden proposal model |
| generate | Create or update the requested program | Authorized specification, C source and hidden resource YAML |
| describe | Document the selected project's existing C source | Markdown description |

The browser displays the specification read-only. Request a revision through chat. The upstream rules allow discussion in the task file and accept unambiguous chat replies. The website hosts questions in Chat and shows confirmed requirements and decisions next to their task heading. A question offers contextual options and a custom reply. Sending the answer uses the ordinary chat path and keeps the decision attached to its project. Previously saved review requests keep their original stage restriction on retry.

The version 2 chat contract keeps the selected draft or project's private information model during proposal and agreement. The C implementation is generated upon user instruction. ZIP export includes the actual YAML model and stores structured discussion in `.uartdebug-dialogue.json`. Import restores the project records and the original bytes of a complete reference group.

The specification pane supports text selection, copying and keyboard scrolling. Searching from chat highlights the matching text. In a new project, the welcome message and the Description guide are centered in their available panes. The guide retains its paragraph alignment and the spacing in the wiring diagram.

The assistant can inspect the current workspace and request named `operate_workspace` actions. Searches use current page contents and can jump to a matching location. Ordinary Description edits use `write_description` and work before C exists. Standard project, notification and editor controls retain their ordinary handlers, account access and browser permission requirements.

New and edited functional headings start with their block number, as in `## 1 Inputs`, `### 1.1 Button` and `#### 1.1.1 Debounce`. The project title and workflow headings for continuation or new task input are unnumbered. YAML uses the heading titles without their block numbers. Older tasks with trailing numbers can still be read and compiled.

`POST /api/avr/ai/canvas` retains the explicit `analyze`, `generate` and `describe` contract for existing integrations. Its review uses inline Markdown remarks; its generation preserves the input specification exactly. The chat transport is an explicit adaptation of those constraints: an authorized chat generation may also author the requested specification. Both transports share canonical materials, resource/code validation, compiler verification, access checks and usage accounting.

Code Description supports direct Markdown editing and authorized edits requested in chat. The assistant receives the current description. A new project displays onboarding guidance until it has a saved description. Markdown canvases render static SVG diagrams.

An empty specification is valid. The agent asks for missing identity, version, target or behavior instead of inventing them. Code generation requires unambiguous hardware and project identity in the resulting specification; an explicitly selected target cannot be silently overridden. Description preserves specification, C and resources.

For UartDebug3 the model receives AGENTS.md and the ordered files in Rules completely. Applicable knowledge entry points include indexed hardware documents and manifest-verified Markdown guides in Common_Solutions. Bounded local retrieval follows repository pointers. Notes, temporary artifacts, protected Problems.md files and unrelated target projects are excluded. Each request pins one immutable materials release.

## Desktop workspace

AI answers and progress appear chronologically in Chat. Chat errors also use the shared notification surface so their details remain available. Compiler and UPDI results, import feedback, storage/account messages and UART action errors use the same notification module. A short toast opens the notification dialog with actionable details. JavaScript stacks, protocol logs and internal errors go only to browser DevTools and are not retained in notification history. The Notifications card opens the history dialog. Compilation and flashing update one operation record instead of adding a toast for each log line or progress stage. Background account feedback has its own record and cannot finish an active operation.

Stop ends browser-side receipt of the current chat response and prevents its later artifact changes from being applied. It does not guarantee cancellation of an already running provider call: server processing and usage accounting may still finish. This action does not roll back changes already applied before it was pressed.

Each new assistant response has one work summary above its answer. While running it shows the current public operation and elapsed time; afterward it retains the completed or interrupted duration. The summary opens the activity history with the shared keyboard-accessible button. Activity starts expanded and folds once when answer text begins; a user's subsequent expansion remains open as more text arrives. The timer itself is not a live announcement. Older responses without recorded work do not invent a duration.

The chat NDJSON transport delivers actual `progress`, `commentary`, `message_reset` and `message_delta` events before its terminal result. The provider uses [Responses API streaming](https://developers.openai.com/api/docs/guides/streaming-responses). Native assistant messages marked [`phase: commentary`](https://developers.openai.com/api/docs/guides/reasoning#phase-parameter) carry brief public updates in the user's language, separate from the structured final answer. Assistant phases are preserved across tool continuations; commentary is excluded from final JSON parsing and never triggers answer folding or a preview reset. Only the decoded top-level final message is previewed. Project JSON, code fields, tool arguments and private reasoning are not streamed into the conversation. Actual documentation, validation, compilation and repair stages remain concise operational statuses. The history displays public updates as prose, omits mechanical tool-preparation rows and groups consecutive identical successful documentation steps without changing stored events. Each commentary item has a stable ID and at most 1024 UTF-8 bytes, using the existing bounded work metadata. A repair can replace its provisional answer preview. Only the validated terminal result applies project artifacts; stop, context changes and errors prevent late application. Partial text and public activity remain available after interruption.

Optional assistant `work` metadata records start/finish timestamps and public events. It has separate limits of 64 events, 16 KiB per message and 512 KiB per collection; when necessary, older activity is shortened with an explicit limited-history notice while message text, branches and duration remain. Pending responses recovered after a crash freeze at their last observed activity instead of counting the time away from the page.

All entry pages use the same service-worker registration and check for updates when loaded or made visible. Online shell requests revalidate the HTTP cache; installation fetches a fresh complete shell before activation. Deployment applies one revalidation policy to HTML, pretty routes and static assets while retaining ETags and the existing security headers. The service-worker cache remains the offline fallback. Updating does not force-reload an open editor, clear local storage or change project/chat records. An ordinary reload loads the published interface; a page served by a legacy worker before its replacement activates can require another ordinary reload after installation. This preserves active editing, AI requests and serial connections instead of navigating them away automatically.

Chats opens the project's complete conversation list inside the existing pane, ordered by recent activity. Each record includes a visible menu for rename, download Markdown and delete with the shared confirmation; the current conversation has the same menu. Search, pinning and archiving are removed. Previously archived conversations reappear in the ordinary list. New chat creates a separate history and composer draft, reusing an already empty automatic chat instead of filling history with empty copies. Automatic titles come from the first user message; a manual title is preserved. Deleting the final chat leaves one empty chat and keeps project files. Switching or starting a chat stops the current response before late changes can be applied. The compact pane retains its noninteractive Chat label and reopens through the shared separator. The composer keeps its model label directly beside Send in one row; a long project name truncates on the left.

Messages support copying their Markdown, copying individual code blocks, retrying a response, and branching from a chosen point. Retry response uses one shared action and single-arrow icon for completed and failed answers. It reuses the same user turn and retains any unrelated composer draft: a failed response replaces only its placeholder, while a completed response adds a saved alternative. Edit also creates alternatives inside the same chat; the inline branch controls restore earlier messages together with their saved continuations. Selecting a variant restores its last selected continuation, including nested choices; an unvisited fork defaults to its most recent saved continuation. Branch from here selects the chosen prefix without discarding its descendants; Resume saved continuation restores that tail, including after reload. These actions keep the chat identity, title and composer draft and use the current project artifacts; they do not restore an older specification or program. Retried reviews keep the review-only action guard, while edited user text is a normal message. The history and message interactions take their reference from [ChatGPT projects and chats](https://learn.chatgpt.com/docs/projects?surface=app), adapted to the desktop editor's narrow pane and shared project files. Voice, public sharing, extra model choices and multimodal uploads are not simulated by controls that lack backend support.

The upper connection panel distinguishes the selected serial adapter from the chip signature read through it. This is the last successful reading, not a permanently open connection: UPDI closes the port after each operation. The adjacent project-target panel shows whether its MCU comes from Auto detection, was chosen manually, matches the detected chip or differs from it. Auto keeps its mode while displaying the resolved chip name; a manual choice survives detection and errors. Detection is invalidated when a new reading starts, the adapter changes or disconnects, or a communication error occurs. Rechecking the same chip keeps its selected package. Flashing rejects a manual target mismatch before erase or programming and keeps the successful signature visible for diagnosis.

Notification history is bounded and stored in `sessionStorage` for the browser tab, so it survives a reload within that session. Dismissing a toast keeps its history entry. The history is separate from project/account synchronization. The old compiler-log subpanel and inline operation-message areas are removed from the workspace. Connection state, target selections, credits and UART data remain in their existing controls and views.

The project/file list, confirmations, account settings, project import and notification details share the modal surface in `ui-controls.css` and the focus stack in `ui-controls.js`. Confirmations that require a decision remain modal; informational feedback opens details only when requested.

Window outlines retain the established smooth action capsules and matching curved cutouts. The drawing used to discuss placement is a schematic, not a specification for literal diagonal construction lines. Capsules retain their button size and vertical arrangement when panes collapse; complementary narrow and wide sections use matching widths.

## Shared desktop UI

All site windows use the foundation in `ui-controls.css`: `ui-panel` owns the frame, `scroll-frame` adds editable-content focus, and `ui-scroll-region` owns scrolling and the readonly keyboard focus indicator. These apply to AVR connection/target/account panels, Chat, specification/code/description, UART connection and TX/RX panels, logs, generator and graph surfaces, dialogs, project menus, select and completion popups, notifications, home cards and legal documents. Existing dialog and third-party completion classes adapt to that same foundation; no additional wrapper or application framework is introduced. Tooltips and chat-message bubbles remain content widgets in their existing shared components.

Each component owns its border, radius, background and shadow settings. Nested components inherit theme tokens, but reset the parent's per-component settings, preventing a dialog's raised shadow or radius from leaking into its inner editor. Page styles retain geometry, typography and explicit variants. Capsule-shaped AVR windows keep their existing SVG outlines; their transparent rectangular shell is configured through the same frame parameters.

AVR (including Chat) and UART use one `bindPanelResizer` implementation for primary-pointer filtering, handle focus, capture/fallback listeners, keyboard direction/endpoints/Shift, and cleanup on pointer release, cancellation, lost capture, blur or window resize. Geometry, collapse thresholds, animation and persistence remain workspace-specific adapters. UART resizing begins from its existing size rather than jumping to the press position. AVR editor measurement completes before the movement animation starts.

History labels and inline message edits use that same text-motion adapter. A framed text area separates its fluid `scroll-frame` from the embedded text layer; the latter keeps its wrapping while the frame changes size. The native text area's old scrollbar is hidden during the transition. This avoids freezing a whole row or leaving an old field border inside an expanding pane.

At an expanded AVR pane's minimum width, a soft directional wave previews further dragging to collapse. It plays once per threshold activation and does not loop while the pointer is held there. Compact panes do not play this cue. Reduced-motion mode shows a still gradient instead; opening and closing retain their existing shared size transitions.

Specification and description use one `createMarkdownDocumentEditor` constructor, one Markdown mode configuration and one `markdown-live-editor` style set. Formatting styles apply only to `is-markdown-live` editors, preserving C syntax colors. Native and CodeMirror-drawn caret/selection states share the same palette. The code gutter has an opaque background so horizontally scrolled source cannot paint over line numbers. Library styles load before application styles.

Content and persistence remain specific to each pane: a specification can exist as a draft, while a description requires a linked guide file. Read-only states enforce that distinction in both enhanced and fallback editors. Chat has its own message/composer content inside the shared workspace resizing behavior.

Shared controls own selection popups, disabled states, focus preservation during option updates and modal focus containment. Project actions dismiss before their parent dialog and restore their trigger's focus. UART checkbox/radio controls retain native keyboard interaction; disconnected sessions are inert for both keyboard and pointer input.

The desktop browser suite checks these contracts through actual focus, typing, selection, keyboard scrolling, resizing, popup updates and UART writes. It probes shared frame parameters on all five page routes and nested components, compares related editor surfaces in equivalent states, includes the textarea fallback, and checks pixels for code leaking under line numbers. Shared pointer-lifecycle unit tests cover capture failure and every cancellation path. These tests run with the existing desktop-browser CI job and unit suite. Rendered expanded, compact and transitional states still require visual review.

## Validation and storage

The server validates structured output before application. New UartDebug3 YAML uses `format: 2`, begins with `consistency_checks`, and includes `project`, `blocks`, `shared`, optional `sources` and `evidence` registries, and `code`. The validator expands groups and inherited origins, checks typed references and snapshot text hashes, and reads existing unversioned models in their original format. A bounded checksum tool supplies UTF-8 digests for actual C and observed excerpts. Scoped generation checks the selected fragments and their dependencies while preserving other fragments and their existing code snapshots. Duplicate keys, aliases and custom tags are rejected. The adapter checks task identity, target, confirmed decisions, file names and applicable pin assignments. Legacy projects retain their resource and C-region validation. Generated C is compiled with bounded repair attempts. The YAML records semantic checks as pending and compilation is reported separately. Hardware behavior still requires hardware verification.

The browser rejects responses if the account, selected project or chat, specification revision, target or relevant project contents changed during the request. Only validated terminal stage output is merged into the current project; streamed answer text is a provisional preview.

The browser and account save one schema-3 project-workspace envelope: source, descriptions, hidden YAML, per-project specification/target/authorship, assets, metadata and current selection. Each project's chats are stored in `miniProjects[instanceId].conversation` as `{schemaVersion: 6, activeThreadId, threads: [{id, title, messages, activeLeafId, selectedChildIds, draft, titleMode}]}`. Messages form an append-ordered tree: each has a `parentId`, and `activeLeafId` selects the end of the visible path, including an internal node when starting a new continuation. Only that path is rendered or sent as model history. Bounded `selectedChildIds` retain one selected child per fork so nested choices survive switching outer branches and reloads. User messages may retain `requestSource` to preserve the review action guard on retry. The unfinished `draftCanvas` and `draftConversation` belong to the same envelope. Older single conversations and collections migrate into linear trees without dropping their messages or drafts; schema-3 archive and pin flags are discarded without removing the conversations themselves. Each project supports up to 32 chats and 100 messages per chat across all branches. Collections retain the 256 KiB per-chat and 2 MiB content budgets through canonical legacy projections that exclude bounded management/tree metadata, request-source flags and default complete statuses. Every saved alternative counts towards the content limits; trees are never silently pruned. The 4 MiB raw workspace limit remains absolute; if migration metadata exceeds it, saving reports an explicit recoverable error rather than trimming history to fit. A received answer stays available to copy if saving fails; deleting an older chat can free space while preserving that active answer and draft. Moving the draft chats into a newly created project writes both changes in one workspace save. Request history is independently bounded. Restored pending responses become interrupted states rather than resuming a request; an empty interrupted response uses a UI fallback instead of adding generated text to stored content. The browser writes the canonical workspace to `ud_avr_programming_state_v8`, reading `v7`, `v6`, `v5`, `v4`, `v3` and then `v2` only when the new key is absent and retaining the old keys for recovery. Writes from already-open old tabs therefore cannot replace the new local tree; account saves additionally reject chat-format and UartDebug3 project-format downgrades at the current revision.

Local checkpoint identity is envelope metadata and is excluded from cloud and AI payloads. Dirty and acknowledged markers bind to that identity. A writer token and pending flag also protect input waiting for its local debounce: an earlier ACK can advance the confirmed base revision without clearing that input’s dirty marker. Every writer checks its ownership, including no-op saves and delayed acknowledgements. If another tab replaced the local envelope, the stale tab pauses and preserves its latest unsent candidate separately without changing the shared envelope or markers. This is an optimistic localStorage fence, not an atomic lock; the account service provides the atomic revision check. A reload reconciles the latest complete snapshot. Independently edited browser copies require an explicit conflict choice rather than an automatic field merge. Ordinary cloud-adoption backups retain three distinct snapshots; unresolved ownership-loss candidates retain one latest copy per losing-tab lineage outside that pruning, and unreadable/future raw data is never pruned. Storage exhaustion leaves edits open and reports a failure; it does not claim a recovery was saved.

Before sending or replacing a workspace, an explicit barrier captures code, description, specification and the scoped chat draft and persists the whole envelope. View hydration does not save old controller data back into the new model. Account replacement invalidates queued editor writes, pending imports, inline renames and asynchronous project actions. Server acknowledgements apply only to their sent revision/checkpoint. After a lost ACK, a revision conflict is acknowledged only if a fresh authoritative read exactly equals the immutable sent snapshot; newer local edits stay dirty, while any divergent cloud document remains an explicit conflict. Validation and size rejections retain the unsaved state, block automatic repetition of that unchanged candidate and allow a new attempt after an edit. Local write failures roll back discrete rename/delete operations. Read-only migration can temporarily need storage for both old and new envelopes; failure preserves the old raw value and prevents cloud adoption.

The account route retains its `files` name for compatibility, with one server revision and one identity/conflict/recovery flow. Conversation changes use that same atomic save; they do not introduce a separate chat store or synchronization route. Older schema-3 snapshots without conversation fields remain readable. Once a project's or draft's chat format is upgraded, older clients cannot downgrade it or erase newer management metadata: such writes receive a refresh-required conflict. No separate instruction save runs in the current browser.

Cloud hydration captures outgoing edits and cancels active work before replacing the workspace model. While that replacement is in progress, canvas activation does not perform an ordinary chat switch. One authoritative chat refresh then adopts the incoming collection without saving the stale controller back to its owner, including when the active chat ID changes after deletion. Authoritative refresh also clears pending draft/work saves and aborts late response callbacks; ordinary user chat/project switches retain their normal save behavior.

Legacy file and instruction records are read only for migration. Existing project canvases, including explicitly empty ones, take precedence; only the formerly active project lacking a canvas can inherit the old shared instruction. The first consolidated write checks both the file revision and `expectedLegacyInstructionRevision` atomically. After that write, legacy file-schema and standalone-instruction writes are rejected. Legacy instruction records remain available for migration/recovery and never override an explicit schema-3 draft. Historical chat rows remain on disk for recovery and are not imported or exposed by the active workspace API. The new `/api/avr/ai/chat` transport operates on the supplied project context; it does not reactivate that old storage. Deleting the final visible project clears that draft, cancels pending saves for the deleted project and saves the empty state. A newly typed draft still survives reload.

Materials installation prepares the website catalog from reviewed templates. The current UartDebug3 revision has none. Its indexed documentation and technical examples remain available to AI through the local read-only lookup. Raw knowledge, project rules and repository test projects stay private.

See [materials deployment](AI_MATERIALS_DEPLOYMENT.md) and [AI service setup](../backend/AI-SETUP.md).
