# The browser tool

The agent can use your own Chrome or Edge, with your logins, in its own group of tabs. It is optional and off by default. You set it up once.

Any agent that uses your logins is a risk: a web page can try to mislead it. Do not use it on sites where one wrong click is costly.

## What you need

- `pa` 0.1.2 or later. Check that `pa --help` lists `browser`. If it does not, [update](./INSTALL.md#update).
- **Google Chrome** or **Microsoft Edge**. Brave, Firefox and other browsers do not work.
- The **[Playwright Extension](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm)**, version 0.7.0 or later.

## Set it up

### 1. Add the extension

Open the browser profile that the agent should use, and add the [Playwright Extension](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm) there. The agent gets the logins of that profile. To keep your main logins apart, make a new profile for the agent.

### 2. Run the setup

```bash
pa browser setup
```

It downloads the browser helper (about 19 MB), then looks for the extension in all your Chrome and Edge profiles. If several profiles have it, choose one.

### 3. Paste the token

1. Open the profile that the setup names, and click the icon of the extension.
2. Copy the whole line: `PLAYWRIGHT_MCP_EXTENSION_TOKEN=...`
3. Paste it in the terminal and press Enter. Nothing is shown as you paste.

Each profile has its own token. A token from another profile does not work.

The setup then connects once as a test, which can take 35 seconds. It saves the token only if the test works. Success looks like this: `Connected, and the token is saved.`

### 4. Turn it on in the chat

In the chat box, turn on **+** → **Browser tool**. If the server was already running, you do not need to restart it. The option can take some seconds to become available.

Try it: "Open news.ycombinator.com and give me the first five titles."

## What it can do

| The agent wants to                                         | What happens                                                   |
| ---------------------------------------------------------- | -------------------------------------------------------------- |
| Read a page, follow a link, or open an address you gave it | It does it.                                                    |
| Open an address that it built itself                       | It asks you, and shows the full address.                       |
| Click a button, type, or choose an option                  | It asks you. You can allow the site for the rest of that chat. |
| Hover an element, drag an item, or drop text or a link on an element | It asks you, like a click.                          |
| Take a screenshot or resize the window                      | It does it.                                        |
| Send, buy, delete, publish or accept a box                 | It asks you every time, also on a site you allowed.            |
| Fill in a password, a card number or a one-time code       | It refuses. You type it in the tab yourself.                   |
| Open the chat page of `pa`                                 | It refuses.                                                    |

- **Ask and Plan** only open and read pages. Clicking, typing, hovering, dragging, dropping and resizing need **Agent**.
- **In a Workspace**, the agent uses your own app on `localhost` without questions, and can read the browser console and the requests of the page.
- **Screenshots** show in the chat where the agent took them. Click one to open it. The model sees them when it can see images.
- **Values of login headers** (Authorization, Cookie) and of fields whose name says password, token or key are hidden before the model reads a request.
- **Your open tabs** are not touched. To share one, drag it into the agent's tab group.
- **Downloads** go to `browser/output/` in your [data folder](./INSTALL.md#your-data).
- **Page text** goes to the model, as everything the agent reads does. Values in password, card and code fields are hidden first.
- **There is no undo.** Editing or retrying a message does not take back what was done on a website.

## Manage it

| Command             | What it does                                                        |
| ------------------- | ------------------------------------------------------------------- |
| `pa browser status` | Shows if it is set up, and what is missing.                         |
| `pa browser setup`  | Sets it up again. Use it to change the profile or save a new token. |
| `pa browser remove` | Deletes the saved token and the helper. Your downloads stay.        |

Run the setup again when you rotate the token, reinstall the extension, or when `pa doctor` says that the helper needs an update.

To end the access completely, run `pa browser remove`, then open the extension and rotate its token.

If you start `pa` with `--home <folder>`, add the same `--home` to these commands.

## Troubleshooting

| You see                                           | Do this                                                                                                           |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| "No profile has it"                               | Add the extension to a Chrome or Edge profile, and run the setup again.                                           |
| "It is turned off"                                | Open `chrome://extensions` (or `edge://extensions`) in that profile, and turn the extension on.                   |
| "It is too old"                                   | On the same page, turn on **Developer mode** and choose **Update**.                                               |
| "That is not the token"                           | Copy the line that starts with `PLAYWRIGHT_MCP_EXTENSION_TOKEN=`.                                                 |
| "The token was not saved"                         | Check that the token is the current one, and comes from the profile that the setup named.                         |
| "npm could not install the browser helper"        | Check your internet connection, and run the setup again.                                                          |
| **Browser tool** is grey in the chat              | Run `pa browser status`. If it says that it is set up, check that the server and the setup use the same `--home`. |
| It worked before, and now Chrome does not connect | Check that the extension is still on. Then run `pa browser setup` with a new copy of the token.                   |

For how it works inside, see [ARCHITECTURE.md](./ARCHITECTURE.md#the-browser).
