# Evals

These tasks measure the agent: the harness and the model together, on real work. They are for people who change this repo. Nothing here ships with `pa`, and you do not need it to use `pa`.

## Which check do I need?

| You changed                                                    | Run                                                     | Needs a model |
| -------------------------------------------------------------- | ------------------------------------------------------- | ------------- |
| Code that should behave as before                              | `npm run check`                                         | No            |
| A prompt, a tool's text, limits, or what is shown to the model | `npm run check`, then `npm run eval -- gate --repeat 3` | Yes           |
| A task in this folder                                          | `npm run eval -- validate`                              | No            |

`npm run check` already covers what the harness decides: its tests run the loop with a scripted model. An eval answers the question those tests cannot: does a real model still get the work done?

To compare this agent with others, use a public benchmark such as [Terminal-Bench](https://www.tbench.ai). It does not belong in this repo.

## Run them

```bash
npm run eval -- run
```

This builds your checkout, starts it on an empty home, gives it each task, and grades the result. It uses your Ollama key (`OLLAMA_API_KEY`, in the environment or in `.env`) and the model `deepseek-v4.1-flash:1214`; `--model` picks another.

```bash
npm run eval -- run --task fix-root-cause,add-feature --repeat 3
```

`npm run dev:eval` opens a viewer with every result and the steps of each run. When a task fails, read its run first: the task can be wrong too.

`gate` compares a run with `baseline.json` and fails when it is worse. A model does not give the same result twice, so use at least `--repeat 3`. The model must be the baseline's: for another one, record a baseline in a file of its own (`--baseline <file>`). Record a new baseline (`baseline --repeat 3`) only for a change you intend.

## Add a task

The best task is a real failure: something the agent got wrong for you. Make it small, and make it fail first.

```
tasks/<name>/
  task.json     the prompt, and what counts as done
  workspace/    the files the agent starts with (leave it out for a Home chat)
  setup.mjs     optional: writes files that are too large to store
  tests/        *.test.mjs, run after the agent finished. It never sees them
  solution/     a correct result, or answer.md with what it should say
  attachments/  files the user attaches, as the text the chat page makes of them
```

```json
{
  "prompt": "`npm test` fails. Find the cause and fix it. Do not change any test.",
  "scope": { "allow": ["src/"] }
}
```

| Field         | Meaning                                                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `prompt`      | What the user says. `followUps` are later messages in the same chat                                                         |
| `scope`       | `allow`: the only paths that may change. Leave it out when nothing may change                                               |
| `answer`      | Patterns the last reply must match, in any of its messages. For questions, not for code                                     |
| `attachments` | `file` in `attachments/`, the `name` the user's file had, and its `source` (text, word or pdf). Sent with the first message |
| `posture`     | `agent` (default), `ask` or `plan`                                                                                          |
| `checks`      | More commands that must succeed, when `tests/` is not enough                                                                |
| `budget`      | `maxPromptTokens` and `maxMinutes`. The run is stopped at twice that                                                        |

Rules for a good task:

- **Grade the result, not the way there.** Another correct solution must pass.
- **Say in the prompt everything the tests check.**
- **No dependencies.** Tests use `node --test`, so a task runs in seconds on every system.

`npm run eval -- validate` proves the grading: each task must fail before the work is done, and pass with its solution. CI runs it on every pull request.

Your own tasks can stay out of the repo: `--tasks-dir <folder>`. A task there can also use a real repository, with `"repo": { "source": "<url or path>", "commit": "<sha>" }` in place of `workspace/`.
