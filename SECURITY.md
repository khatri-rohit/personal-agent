# Security

## Reporting a problem

Please report it privately: on GitHub, open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue.

## What protects you

- **Only this computer.** The server listens on loopback. The chat page needs no sign-in; a web page on another site or port is refused, and other programs need the token in `~/.local/personal-assistant/api-token`.
- **Approvals.** Only the chat page can answer an approval; the token other local programs use cannot.
- **The project folder is not trusted.** A `.env` file or a skill in it cannot change the harness's settings or replace a built-in skill.
- **Your key** is in `~/.local/personal-assistant/credentials.json`, readable only by you where the system supports file permissions. Each key is sent only to its own provider (Ollama, OpenCode), and the commands the agent runs do not get it in their environment.
- **The browser is opt-in.** It works only after `pa browser setup`, and only when you turn it on in the chat. The agent asks before it acts on a site, and every time before it sends, buys or deletes. It does not type passwords, card numbers or one-time codes. [All the rules](./BROWSER.md#what-it-can-do).

## What does not

- **There is no sandbox.** File tools stay inside the workspace folder, but a command you approve, or that the rules allow without asking, runs with your permissions. It can read what you can read, including the files above.
- **Programs on this computer** can send the same requests as the chat page, and so use the agent and answer its approvals. That includes a command the agent runs, and other people's accounts on a shared computer.
- **The model sees what it reads.** File contents, command output and web pages in a chat are sent to the chat's provider: Ollama, or OpenCode and the company that runs the model you pick there. Turning on "More web sources" in Settings also sends searches and page addresses to Firecrawl and Tavily.
- **The browser uses your logins.** A web page can try to mislead the agent, and what it does on a website cannot be undone. The extension's token is in `~/.local/personal-assistant/browser.json`, which other programs of yours can read.
- **Undo needs Git.** Without it, changes the agent makes cannot be undone.
- **`pa run` has no undo.** It works on the folder you run it in and can edit files there, without keeping their earlier versions. Commit your work first, or add `--ask` to only read.
- **`--host`** with any address other than this computer's exposes the server to your network. Do not use it.
