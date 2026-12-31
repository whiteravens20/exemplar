<div align="center">
    <img src="docs/img/logo.jpg" alt="Exemplar logo" width="200">
<br /><br />

# Exemplar

Self-hosted Discord bot for one server: an AI assistant in DMs that runs on your own n8n, and moderation by slash command or by AI.

<br />

[![Latest release](https://img.shields.io/github/v/release/whiteravens20/exemplar)](https://github.com/whiteravens20/exemplar/releases/latest)
[![Tests](https://github.com/whiteravens20/exemplar/actions/workflows/test.yml/badge.svg?branch=dev)](https://github.com/whiteravens20/exemplar/actions/workflows/test.yml)
[![Release](https://github.com/whiteravens20/exemplar/actions/workflows/release.yml/badge.svg)](https://github.com/whiteravens20/exemplar/actions/workflows/release.yml)
[![CodeQL](https://github.com/whiteravens20/exemplar/actions/workflows/codeql.yml/badge.svg)](https://github.com/whiteravens20/exemplar/actions/workflows/codeql.yml)
[![Security scan](https://github.com/whiteravens20/exemplar/actions/workflows/security.yml/badge.svg)](https://github.com/whiteravens20/exemplar/actions/workflows/security.yml)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/whiteravens20/exemplar/badge)](https://scorecard.dev/viewer/?uri=github.com/whiteravens20/exemplar)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

<br />

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-5FA04E?style=flat&logo=nodedotjs&logoColor=white)
![discord.js](https://img.shields.io/badge/discord.js-5865F2?style=flat&logo=discorddotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?style=flat&logo=postgresql&logoColor=white)
![n8n](https://img.shields.io/badge/n8n-EA4B71?style=flat&logo=n8n&logoColor=white)
![Vitest](https://img.shields.io/badge/Vitest-6E9F18?style=flat&logo=vitest&logoColor=white)

</div>

**Why this exists:** Exemplar was built for one Discord server that wanted an AI assistant without sending its members' messages to someone else's bot. The bot runs on your machine, the assistant is a workflow in your own n8n, and the bundled workflows answer with local models through Ollama. The moderation, reaction roles and staff log the server needs come with the same bot.

---

## Try It Now

There is no public instance: you create your own Discord application, run one bot for one server and bring your own n8n. You need Docker with Compose, and an n8n instance with a chat model. The bundled workflows use [Ollama](https://ollama.com/), and the assistant's web search uses a SearXNG instance if you have one.

**1. Create the Discord application.** In the [Developer Portal](https://discord.com/developers/applications), create an application. On its **Bot** page, copy the token and turn on **Server Members Intent** and **Message Content Intent**. Invite the bot to your server with the `bot` and `applications.commands` scopes and the permissions [docs/SETUP.md](docs/SETUP.md#invite-the-bot) lists.

**2. Configure it.**

```bash
git clone https://github.com/whiteravens20/exemplar.git
cd exemplar
cp .env.example .env
```

Fill in `.env`. The minimum is:

| Variable               | Description                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DISCORD_TOKEN`        | Bot token                                                                                                                                         |
| `DISCORD_CLIENT_ID`    | Application ID                                                                                                                                    |
| `DISCORD_SERVER_ID`    | The one server the bot serves                                                                                                                     |
| `N8N_WORKFLOW_URL`     | Production URL of the assistant workflow's webhook                                                                                                |
| `N8N_API_KEY`          | Random shared secret (`openssl rand -hex 32`) sent as `X-API-Key`; must match the webhooks' Header Auth credential. Not an n8n API key            |
| `ALLOWED_ROLES_FOR_AI` | Comma-separated role IDs allowed to use the assistant; empty lets everyone use it                                                                 |
| `DB_PASSWORD`          | PostgreSQL password. `DB_HOST`, `DB_PORT`, `DB_NAME` and `DB_USER` default to `localhost`, `5432`, `discord_bot` and `bot_user`; Compose sets the host itself |

Every other option (language, AI moderation, dashboard, response texts, mod-log channel, limits) is documented inline in [`.env.example`](.env.example).

**3. Import the n8n workflows.** Two ready-made workflows ship in `docs/`. In n8n, use **Workflows → Import from File** for each:

| File                                                                     | Bot variable                  | Purpose                                                                      |
| ------------------------------------------------------------------------ | ----------------------------- | ---------------------------------------------------------------------------- |
| [`docs/assistant-workflow.n8n.json`](docs/assistant-workflow.n8n.json)   | `N8N_WORKFLOW_URL`            | DM assistant: routes `chat` / `code`, web search, Wikipedia, Postgres memory |
| [`docs/moderation-workflow.n8n.json`](docs/moderation-workflow.n8n.json) | `N8N_MODERATION_WORKFLOW_URL` | AI moderation verdicts (optional)                                            |

After importing, fill in what every installation has to supply itself; each node's note says what it expects:

1. **Header Auth** credential on each webhook: header `X-API-Key`, value = your `N8N_API_KEY`.
2. **Ollama** credential on the model nodes, or swap them for another provider's chat-model node.
3. **Postgres** credential on *Postgres Chat Memory*, pointing at the **bot's own database**, so `/flushmemory` and `/flushdb` can clear the n8n memory. With n8n on another host, publish the database port first; see [Letting n8n reach the database](docs/DOCKER_SETUP.md#letting-n8n-reach-the-database).
4. The **SearXNG URL** in *web_search*. The instance must allow `format=json` and must not rate-limit n8n: list n8n's IP in `pass_ip` in `limiter.toml`, or run the instance with the limiter off. Without SearXNG, delete the node and the assistant keeps Wikipedia.
5. **Activate** the workflow and copy the webhook's production URL into `.env`.

**4. Start it.**

```bash
docker compose up -d
docker compose logs -f discord-bot
curl http://localhost:3000/health
```

Compose builds the image, starts PostgreSQL, waits for it to be healthy, runs pending migrations and starts the bot, which registers its slash commands with Discord. Send the bot a DM to talk to the assistant, and `/help` there for the commands you may use. Release images are also published to `ghcr.io/whiteravens20/exemplar` (tags `X.Y.Z`, `X.Y`, `X`, `main` and its alias `latest`), each tag only once the scan of the image has passed; see [docs/DOCKER_SETUP.md](docs/DOCKER_SETUP.md).

If Exemplar is useful to you, a ⭐ on GitHub helps other people find it.

## What It Does

- **An AI assistant in DMs** — a plain DM goes to your n8n workflow in `chat` mode, `/code <message>` in `code` mode, routed to a coding model. The bundled workflow gives the chat model web search (SearXNG), Wikipedia and per-user memory in PostgreSQL
- **Access by role** — with `ALLOWED_ROLES_FOR_AI` set, only members holding one of those roles may use it and everyone else gets a "no permission" reply; a mention in a channel points people to DMs
- **Conversation memory** — the last 20 exchanges of each member, kept for 24 hours and sent to n8n with every message; `/flushmemory` clears them, and the bundled workflow's memory too when n8n keeps it in the bot's database
- **Moderation from DMs** — `/kick`, `/ban`, `/unban`, `/mute`, `/unmute` and `/warn` act on your server after checking the moderator's permissions and the role hierarchy, and a member who is warned, muted, kicked or banned gets a DM with the reason
- **AI moderation, if you want it** — messages in the channels you enrol go to a second workflow that answers `allow`, `warn`, `timeout` or `delete`, carried out like a moderator's command. Every eligible message is checked, and shadow mode reports what it would do before you let it act ([docs/AI_MODERATION.md](docs/AI_MODERATION.md))
- **Escalation** — 3 active warnings mute a member and 100 in total ban them, whether a moderator or the AI gave them (both configurable)
- **Reaction roles** — members take a role by reacting to a message and drop it by removing the reaction; a binding can DM the reply of `/rules` or `/help` instead ([docs/REACTION_ROLES.md](docs/REACTION_ROLES.md))
- **A staff log** — the mod-log channel and the dashboard get every moderation action, the reaction roles and their changes, `/flushdb`, members who join and leave, and what staff, other bots and AutoMod do to members in Discord itself: roles, timeouts, nicknames, bans, prunes and deleted messages ([docs/STAFF_LOG.md](docs/STAFF_LOG.md))
- **A welcome DM** — a member joining for the first time gets your greeting and pointers by DM, with their mention and the server's name filled in; at most five a minute, so a raid cannot use up the bot's DMs ([docs/WELCOME_DM.md](docs/WELCOME_DM.md))
- **English and Polish** — everything the bot writes to Discord is translated, `BOT_LANGUAGE` picks the server's language, and another language takes one file ([docs/I18N.md](docs/I18N.md))
- **Keeps running without its database** — when PostgreSQL is unavailable, the bot falls back to in-memory state and picks the database up again, without a restart, once it is back
- **An optional dashboard** — a read-only page behind Discord sign-in with the staff log, the AI's decisions and their reasoning, and each member's history ([docs/DASHBOARD.md](docs/DASHBOARD.md))

## Commands

All commands are slash commands and run in **DMs with the bot**. Used in a server channel they return the mention response instead.

| Command                            | Who              | What it does                                                           |
| ---------------------------------- | ---------------- | ---------------------------------------------------------------------- |
| `/help`                            | AI roles, admins | List the commands you can use                                          |
| `/rules`                           | everyone         | Show the server rules                                                  |
| `/code <message>`                  | AI roles         | Ask the coding model                                                   |
| `/flushmemory`                     | AI roles         | Clear your conversation history (bot and n8n memory)                   |
| `/warnings`                        | AI roles, admins | Your active warnings                                                   |
| `/kick <user> [reason]`            | Kick Members     | Kick a member                                                          |
| `/ban <user> [reason]`             | Ban Members      | Ban a member                                                           |
| `/unban <user_id>`                 | Ban Members      | Remove a ban                                                           |
| `/mute <user> <duration> [reason]` | Timeout Members  | Timeout a member, e.g. `10m`, `1h`, `1d`                               |
| `/unmute <user>`                   | Timeout Members  | Remove a timeout                                                       |
| `/warn <user> <reason>`            | Timeout Members  | Issue a warning                                                        |
| `/warnings [user]`                 | admins           | All warnings, or one user's                                            |
| `/stats [days]`                    | admins           | Usage statistics (default 7 days)                                      |
| `/flushdb confirm:true`            | admins           | Clear conversation data (bot and n8n), keeping users and warnings      |
| `/reactionrole add\|remove\|list`  | Manage Roles     | Bind a message + emoji to a role or a command, remove or list bindings |

## How It Works

Exemplar is one Node.js process that signs in to Discord as your bot and serves the one server in `DISCORD_SERVER_ID`. Its slash commands are registered with Discord at every start and run only in DMs with the bot.

A DM to the bot is checked before anything leaves it: with `ALLOWED_ROLES_FOR_AI` set, the member has to hold one of those roles on your server, and every member has to stay within five messages a minute and 4,000 characters. The bot then posts the message to your n8n webhook with the shared `X-API-Key` and the member's last 20 exchanges with the bot from the past 24 hours, waits up to two minutes, and sends the answer back split into messages Discord accepts. Everything else is the workflow's choice: which model answers, which tools it may use and what it remembers. When n8n cannot be reached, takes too long, has no such workflow or refuses the key, the member is told which.

A moderator's command and an AI moderation verdict end in the same place. The command first checks that the moderator holds the Discord permission it needs and outranks the member. Then one shared layer carries out the action and writes the entry to the mod-log channel and to the log the dashboard reads; a member who is warned, muted, kicked or banned, or whose message is deleted, gets a DM with the reason. AI moderation sends the messages of the channels you enrol to a second workflow, a few at a time, and sends one that got no answer again. In shadow mode it only reports what it would have done.

PostgreSQL holds the conversation history for 24 hours, the warnings (each active for 30 days, and kept for the lifetime count), the usage statistics and the staff log for 90 days, and the reaction-role bindings. If the database goes away, the bot carries on with what it keeps in memory and reconnects by itself. `/health`, `/alive` and `/ready` on `HEALTH_CHECK_PORT` tell an orchestrator how it is doing, and the optional dashboard runs on a port of its own.

[docs/PROJECT_STRUCTURE.md](docs/PROJECT_STRUCTURE.md) goes through the code.

## Documentation

| Document                                                  | What it covers                                                                      |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [docs/QUICKSTART.md](docs/QUICKSTART.md)                  | The shortest path to a running bot, with Docker or without                          |
| [docs/SETUP.md](docs/SETUP.md)                            | The Discord application and its permissions, n8n and the environment, step by step |
| [docs/N8N_INTEGRATION.md](docs/N8N_INTEGRATION.md)        | What the bot sends to n8n and expects back, and the bundled assistant workflow      |
| [docs/AI_MODERATION.md](docs/AI_MODERATION.md)            | The moderation workflow, its settings, and rolling it out in shadow mode first      |
| [docs/REACTION_ROLES.md](docs/REACTION_ROLES.md)          | Binding a message and an emoji to a role or a command                               |
| [docs/STAFF_LOG.md](docs/STAFF_LOG.md)                    | What the mod-log channel and the dashboard get, and what it needs                   |
| [docs/WELCOME_DM.md](docs/WELCOME_DM.md)                  | The DM a member gets when they join, and who gets it when                           |
| [docs/DASHBOARD.md](docs/DASHBOARD.md)                    | The read-only logging dashboard and its Discord sign-in                             |
| [docs/I18N.md](docs/I18N.md)                              | The bot's language, and adding or correcting a translation                          |
| [docs/DATABASE.md](docs/DATABASE.md)                      | The schema, what is kept and for how long, and migrations                           |
| [docs/DOCKER_SETUP.md](docs/DOCKER_SETUP.md)              | Docker Compose and plain containers, volumes and networking                         |
| [docs/DEPLOYMENT_CHECKLIST.md](docs/DEPLOYMENT_CHECKLIST.md) | What to check before and after the bot goes into production                      |
| [docs/PROJECT_STRUCTURE.md](docs/PROJECT_STRUCTURE.md)    | How the code is laid out and how a message moves through it                         |
| [docs/FAQ.md](docs/FAQ.md)                                | Common questions and problems                                                       |
| [.github/CICD.md](.github/CICD.md)                        | The CI workflows, branch protection and releases                                    |

## Development

Node.js and npm in the versions `engines` in [`package.json`](package.json) asks for, and PostgreSQL 14 or newer:

```bash
git clone https://github.com/whiteravens20/exemplar.git
cd exemplar
npm ci
cp .env.example .env    # then fill it in
npm run build
npm run migrate:up
npm run dev
```

`npm run dev` rebuilds and restarts the bot whenever something under `src/` changes. `npm test`, `npm run typecheck` and `npm run lint` run the checks CI runs. To run it without Docker in production, `npm start` starts the built bot.

Logs go to the console and to `logs/combined.log` and `logs/error.log`. Under Docker Compose the files are in the `bot_logs` volume: `docker compose exec discord-bot tail -f logs/combined.log`.

[CONTRIBUTING.md](CONTRIBUTING.md#development-setup) has the rest.

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request, against `dev`.

## Code of Conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). By participating, you are expected to uphold this code.

## Security

Found a vulnerability? Do not open a public issue — use [private vulnerability reporting](https://github.com/whiteravens20/exemplar/security/advisories/new). [SECURITY.md](SECURITY.md) says what to include and how soon to expect an answer, and lists what the bot guarantees and what it does not protect against.

## How the code is written and checked

Exemplar is built using AI coding tools. The maintainer decides what gets built and is responsible for everything that is merged. The project relies on checks that anyone can inspect, and before a release is published a group of human testers tries the release candidate at the maintainer's request.

**What a change goes through**

- Every pull request runs lint, the test suite, type checking and a build, and is merged only after they pass ([test.yml](.github/workflows/test.yml)). The parts that act on your server have tests of their own: moderation actions, permission and role-hierarchy checks, the dashboard's sign-in, sessions and access control, and the rate limiter.
- CodeQL, `npm audit`, Trivy scans of the repository and of the image, and zizmor's audit of the workflows run on pull requests and again every week ([codeql.yml](.github/workflows/codeql.yml), [security.yml](.github/workflows/security.yml)).
- Pull requests other than automated dependency updates also get an automated review by an AI reviewer that looks for security, correctness and supply-chain problems. It is an extra check, not one of the gates.
- Commits are signed, and the [OpenSSF Scorecard](https://scorecard.dev/viewer/?uri=github.com/whiteravens20/exemplar) results are public.

**What the maintainer decided and read**

- AI moderation checks every eligible message, and a late verdict is better than none: messages wait their turn, and a failed check is retried instead of dropped.
- A verdict from the moderation workflow is carried out through the same action layer as a moderator's slash command, and the feature has a shadow mode that only reports what it would do, meant to be run first.
- Changes to the code that acts on a server or guards access are read line by line by the maintainer: `src/utils/moderation-actions.ts`, `src/utils/permissions.ts` and the dashboard's sign-in, session and access-control modules in `src/api/dashboard/`.

If something looks wrong, open an issue. For a vulnerability, follow [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
