# Changelog

## 0.3.0 (2026-12-26)

- Fixed: harmless commands no longer stop the agent. `npx tsc | tail -20`, `2>/dev/null`, `git stash push`, a script passed with `<<EOF`, the temporary folder, `curl` to this computer and reading GitHub with `gh` now run without a question.
- Changed: the agent asks before it stops a program, runs `git clean`, `git reset --hard`, `git branch -D` or `git stash drop`, or deletes a `.env` file.
- Changed: an approval says why it asks, and covers only what it shows. Allowing `gh pr edit` no longer allows every `gh` command, and a whole drive or user folder cannot be allowed at once. A push that overwrites or deletes a branch asks every time.
- Fixed: a check shortened with `| tail` reports its own result, so the agent does not run it twice.
- Fixed: `pa update` works on Windows.
- New: OpenCode as a provider, next to Ollama. Connect it in Settings → Models and accounts, or with `pa auth login opencode`. One key serves pay as you go and a Go plan; Go works in workspace chats only.
- New: Settings → Usage shows the tokens, the cost and the limits of each account, by day and by model. Older chats are counted too.
- Changed: all settings are in one window: General, Models and accounts, Usage, Profile and Memory. Switches apply at once.
- Changed: a dot on Settings says that memory suggestions are waiting.
- New: `pa run --provider <name> --model <id>` picks the model of a terminal run, which ends with what it cost.
- Fixed: a cloud model used through Ollama Local pauses at the account's usage limit instead of failing.
- Fixed: the thinking picker showed the weakest level, and used it, for a model that does not state its default.
- Fixed: a chat remembers its provider. A chat on Ollama Local opened on whichever provider was used last.
- Fixed: `pa auth login` crashed on Windows after a key was refused.
- New: the agent makes any kind of file you ask for in a workspace chat (Word, PDF, spreadsheet, image), and looks at the result when its model can see images.
- New: a Download button on every file in the "Changed files" list under a reply.
- Fixed: the agent opened images and other binary files as unreadable text.
- Fixed: a new chat could not start with several large images.
- New: attach text files to a message, in Home and Workspace chats: Markdown, CSV, logs, code. The agent gets a reference and reads what it needs. Before you send, click a file to see the text the agent will get.
- New: attach Word files (.docx) and PDFs with text. Tables keep their columns, and the values of a filled PDF form are included.
- New: scanned PDF pages are read on this computer (OCR), so any model can use them. The file says "scan: check numbers", because OCR can get words and numbers wrong. English and other Latin letters, Chinese and Japanese.
- Fixed: links to files in the agent's replies download the file. They showed as "[blocked]".
- Fixed: on Windows, a command longer than about 8,000 characters was cut off without a word.
- Fixed: a chat that could not be read looked empty, and one damaged line in it could remove every message after it. The page now says that the chat could not be loaded and offers to try again, and a damaged line costs only itself.
- Fixed: a command that was cut off by a cancel or a crash was shown as skipped. It now says that its result is not known, and the agent checks before it goes on.
- New: when a run stops early with edits that were not checked, or with a failed check, the next message in that chat reminds the agent.
- Fixed: undo left out the files of a run that crashed and still said it was done. A run that crashes from this version on can be undone, with a warning when your own later edits may be included.
- Fixed: an undo that could not be done stopped the whole server.
- Fixed: a settings, plan or key file could be left half-written after a crash, and a key file that could not be read could lose the key of another provider.
- Removed: the sub-agent models in Settings → Models, and `model:` in your own agent files. A sub-agent always uses the chat's model. Your summary model is kept.

## 0.2.0 (2026-12-23)

**Before you update:** `pa run` can now change files in the folder you run it in, and there is no undo for that command. Use `--ask` to only read.

- New: while the agent works, the chat shows its plan as a live list: the goal, and which steps are done, current, still to do, or dropped and why.
- New: the agent is reminded of the step it is at, and asked once about open steps before it finishes. Its reviewer sees them too.
- New: a plan left by an earlier request is followed only when the agent goes on with it. When you ask for part of a plan, the agent records that part as its limit, and the limit never grows by itself.
- New: the agent reports a step by its number alone, and can drop a step only with a reason.
- Fixed: a list call that the agent filled in wrongly could empty the list without a word. It is now refused, and the list stays.
- Changed: decisions stay in view after a plan is made final.
- Fixed: cancelling a run could stop the whole server, when a tool that had just started then failed.
- Fixed: with `--no-ui`, a run waited forever at the first step that needed your approval. That step is now refused, and the agent says what it could not do.
- Changed: `pa run "<question>"` works on the folder you run it in, and can edit files and run allowed commands there. Commands that need your approval are refused. Add `--ask` to only read, or `--mode home` for an answer without files, as before.
- Changed: `pa run` stops at an option it does not know. It used to send it to the model as part of the question.

## 0.1.3 (2026-12-14)

- `pa update` installs the latest published `pa-ai` from npm (`--check` only reports). Stop the server first.
- Workspace chat: type `@` to pin files, folders, or past chats as path references (the agent reads them with its tools). Home threads stay chat-only.

## 0.1.2 (2026-12-12)

- The agent can use your own Chrome or Edge, with your logins. Run `pa browser setup` once, then turn on **+** → **Browser tool** ([guide](./BROWSER.md)).
- `pa browser status` and `pa browser remove` show and end the access. `pa doctor` shows the state too.

## 0.1.1

- No sign-in: the command opens straight into the chat.
- Choose the provider with **+** → Provider, or in Settings → Models: Ollama Cloud (with your key) or Ollama Local (with its address).
- The model picker lists what the provider offers now: all of Ollama Cloud's chat models, or the ones installed locally.
- The thread list loads in pages.

## 0.1.0 (2026-12-07)

The first version that installs as one package, without the repo or a `.env`.

### New

- `pa start` (or `pa web`) opens the chat on the folder you run it in; a second start uses the same server.
- The app asks for your Ollama key and saves it. `auth login | list | logout` does the same in the terminal.
- `doctor` prints what the install found.
- Voice and System 1 turn on by themselves when their local service and model are running, and are hidden when not.
- Settings → Models: sub-agent and summary models come from your Ollama account; "More web sources" turns on Firecrawl and Tavily.

### Changed

- An env file is read only in development (`--dev-env`, which the repo's npm scripts pass).
- `PORT` and `HOST` are no longer read: use `--port` and `--host`.
- `AGENT_MODEL_FAST`, `AGENT_MODEL_STRONG`, `AGENT_MODEL_SUMMARY` and `TITLE_MODEL` are no longer read. Pick models in Settings; a title always uses its thread's model.
- Recording every model call is off; `AGENT_RECORD_MODEL_CALLS=1` turns it on.
- `agent eval` is gone: use `npx nx run @agent/agent-eval:<target>`.
- Reading replies aloud needs Speaches; the browser's voice is no longer used.
