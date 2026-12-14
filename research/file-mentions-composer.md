# File mentions in the chat composer — research notes

**Question.** Before building `@`-file mentions in the composer (mirroring thread mentions), what do the reference products and harness-engineering documents say about trigger UX, what a mention inserts (path reference vs inline content), folder mentions, caps, and how the pattern interacts with context management (compaction, prompt caching)?

**Date.** 2026-12-13. Official docs, engineering blogs, and changelogs, read live in two research passes. Third-party claims are marked.

## 1. Reference products

### Claude Code (code.claude.com/docs)

| Aspect             | Documented behavior                                                                                                                                                                                                                    | Source                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Trigger            | Typing `@` in the prompt "trigger[s] file path autocomplete"; Tab accepts. With cross-session messaging (v2.1.232+), typing ≥1 letter after `@` also suggests live sessions.                                                           | https://code.claude.com/docs/en/interactive-mode                           |
| Insert semantics   | Default is **inline content**: "Use @ to quickly include files or directories without waiting for Claude to read them." Content is included when it fits the Read tool limit (25,000 tokens default); text files >256 KB are excluded. | https://code.claude.com/docs/en/common-workflows                           |
| Directories        | "Directory references show file listings, not contents" (`@src/components`). Paths may be relative or absolute; multiple mentions per message.                                                                                         | https://code.claude.com/docs/en/common-workflows                           |
| Reference mode     | Opt-out env `CLAUDE_CODE_DISABLE_FILE_MENTIONS=1` (v2.1.299+): "Claude then receives the paths you referenced with a note to read them using its file tools."                                                                          | https://code.claude.com/docs/en/common-workflows                           |
| Guard bypass       | Default inline makes **no tool call**, so PreToolUse hooks do not run; a Read-deny rule or the env var restores hook coverage.                                                                                                         | https://code.claude.com/docs/en/common-workflows                           |
| Extra context      | `@` file refs also attach CLAUDE.md from the file's directory and parents; MCP resources are `@github:repos/owner/repo/issues`.                                                                                                        | https://code.claude.com/docs/en/common-workflows                           |
| Memory imports     | CLAUDE.md `@path` imports **always inline** (recursive, max 4 hops); outside-workdir imports show a first-session approval dialog.                                                                                                     | https://code.claude.com/docs/en/memory                                     |
| Permissions        | Reads and greps inside the working directory need no approval; `/permissions` lists all rules and their settings sources.                                                                                                              | https://code.claude.com/docs/en/permissions                                |
| Bug class to avoid | 2.1.346 fixed "the `@` list attaching the wrong file or none for names with non-English letters, symbols, spaces" — query matching must handle unicode/space names.                                                                    | https://raw.githubusercontent.com/anthropics/claude-code/HEAD/CHANGELOG.md |

### Cursor (cursor.com docs/help)

| Aspect           | Documented behavior                                                                                                                                                                                                                                                                                                                                                                                                                                    | Source                                                                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trigger + items  | "Type `@` in the chat input": **Files & Folders** (`@auth.ts`, `@src/components/`, typing `/` after a folder navigates deeper), plus **@Terminals, @Chats, @Commit, @Branch, @Browser**; repeat `@` to attach several items.                                                                                                                                                                                                                           | https://cursor.com/cn/help/customization/context                                                                                                                                                                |
| Insert semantics | Official page says only "include files or folders" — no snippet-vs-full-file, size threshold, or `.cursorignore` interaction is documented. Legacy docs source: @Files attached path + preview (enough to disambiguate same-name files); @Folders attached the folder structure so the agent explores with its own tools. Third-party guide (marked, not official): content is attached, folder mentions are heaviest, `.cursorignore` paths excluded. | https://cursor.com/cn/help/customization/context · legacy docs via https://deepwiki.com/getcursor/docs/4.1.1-file-and-code-references · https://www.learncursor.dev/learn/cursor-basics/at-mentions-and-context |
| Rules mode       | `.cursor/rules/*.mdc` with frontmatter. A rule referencing a file by path (`@service-template.ts`) is **tool-resolved**: "when the rule triggers and the file's content is needed, the Agent uses its tools to read it. File content is not inserted inline into the prompt." Rules can also be applied when `@`-mentioned in chat.                                                                                                                    | https://cursor.com/cn/docs/rules                                                                                                                                                                                |

### OpenAI file search (developers.openai.com)

Search results are **not** returned by default — only annotations (references to files) appear in output text; full results require `include: ["file_search_call.results"]`. Caps: 1–50 results; 5,000,000 tokens per file. The platform returns references and lets the caller pull content on demand. — https://developers.openai.com/api/docs/guides/tools-file-search

## 2. Harness-engineering literature (context management)

- **Just-in-time identifiers** (Anthropic, 2025-09-29): agents keep lightweight identifiers — file paths, stored queries, web links — and load data at runtime via tools instead of preloading. https://www.anthropic.com/research/effective-context-engineering-for-ai-agents
- **Hybrid retrieval**: stable preamble (CLAUDE.md) up front; glob/grep for just-in-time file access, "bypassing the issues of stale indexing". Named trade-off: runtime exploration is slower than preloading and can chase dead ends. Same source.
- **Compaction**: summarize near-limit conversations preserving decisions, unresolved bugs, implementation details; discard redundant tool outputs; Claude Code continues with the compressed context **plus the five most recently accessed files**. Tool-result clearing is "one of the safest lightest touch forms of compaction". Same source.
- **Tool caps with sensible defaults**: "restrict tool responses to 25,000 tokens by default"; use pagination, range selection, filtering, truncation; error text should steer agents to small targeted searches. https://www.anthropic.com/research/writing-tools-for-agents
- **Restorable compression** (Manus, 2025-07-18): the file system is "the ultimate context"; drop content only when the path/URL that restores it survives — web content omitted only if the URL is preserved, document contents omitted only if the path remains. https://manus.im/en/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus
- **KV-cache discipline** (Manus): keep the prompt prefix stable and append-only; do not mutate earlier observations; do not add or remove tools mid-run. Same source.
- **Server-side clearing with placeholders** (Claude Platform, beta `context-management-2025-06-27`): clear oldest tool results (file contents, search results) past a trigger, keep N recent, replace cleared content with placeholder text; clearing invalidates cached prompt prefixes, so clear enough to be worth it. https://platform.claude.com/docs/en/build-with-claude/context-editing
- **State layering** (OpenAI): "Mixing local replay with server-managed state can duplicate context unless you are deliberately reconciling both layers." https://developers.openai.com/api/docs/guides/agents/running-agents

## 3. The pattern tension, and how our architecture resolves it

Chat products default to **inline content with large caps** (fast: no tool round-trip). The literature — plus Claude Code's own reference mode and Cursor's rules mechanism — prefers **path references resolved by tools**: fresh content (no stale snapshot), short stable prompt lines, restorable after compaction, and covered by the tool layer's guards and permissions. Claude Code's hook-bypass note is the sharpest warning: inline insertion without a tool call skips every guard the tool layer has.

For our harness the ledger decides it:

1. Attachments persist in the ledger and re-enter context on later runs (compaction replays attachments as reference lines). Inline content in an attachment would be a permanent stale snapshot re-sent every run — exactly the non-restorable state Manus's rule forbids. A path reference stays correct and cheap.
2. The reference mechanism already exists and is proven for threads (`read_thread`). Files have the same shape via `read_file`/`glob`/`grep`, which are already path-jailed to the workspace.
3. Prompts must rebuild identically run-to-run (prefix stability). A one-line `- File: <path>` is stable; inlined content churns the prompt.

Verdict: **path reference, never inline** — functionally the mode Claude Code ships behind `CLAUDE_CODE_DISABLE_FILE_MENTIONS=1`, with wording like theirs: paths "with a note to read them using its file tools."

## 4. Locked build decisions (research-applied)

1. **Mention = reference.** `FileMentionAttachment { type: 'file', path, name, … }`; the references block renders `- File: <path>` / `- Folder: <path>` with a note pointing the model at `read_file`/`glob`/`grep`. No content in the ledger, ever. (§2 restorable compression; §3)
2. **Trigger + picker** match the products' shape: one `@` menu, two sections (Files & Folders; Past Chats), live filter over name+path and title+folder, `Added`-disabled rows for already-attached items. Query matching must be unicode/space safe (Claude Code 2.1.346 bug). (§1)
3. **Files and folders both**, per the target screenshots. A folder mention is a reference the model explores with `glob`/`grep`. Deliberate divergence from Claude Code, which inlines directory listings — inlining would violate decision 1.
4. **Caps with sensible defaults**: ≤6 file mentions per message (parity with `MAX_THREAD_MENTIONS = 6`); the service listing walk is bounded (~2000 entries; ignore `node_modules`, `.git`, `dist`, `build`, lockfiles, binaries) — truncation with defaults. (§2 tool caps; OpenAI result caps)
5. **Keep the `@token` in the composer text**, same pattern as `/skill`. Pick completes `@path` / `@"title with spaces"` at the caret; a highlight overlay colors known tokens; attachments are derived from those tokens at send. File _bytes_ still never enter the ledger — only the path identifier. Legacy chip-only messages still render chips when the token is absent from content.
6. **One new route** `workspace.files` (GET, `?threadId=` overlay like `skills.list`) + `PROTOCOL_VERSION` bump to 7; the HTTP contract tests pin every route, so the registration is verified. The service-side bounded walk is the single source of file candidates.
7. **Not adopted**: default-inline or hybrid small-file inlining (ledger replay, staleness, guard bypass); CLAUDE.md-style auto-discovery of peripheral files; inlined directory listings.

## 5. Open/unverified after the passes

- Cursor's exact chat-attach insert semantics are not officially specified (legacy-source and third-party only); does not affect our design.
- Claude Code's cross-session `@` suggestions (v2.1.232+) concern session messaging, not a read-tool equivalent; n/a for us today.
- No official source documents an "always inline small files" threshold; Claude Code's documented caps are the 25k-token Read limit and the 256 KB exclusion.
