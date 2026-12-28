# FAQ

## General

### Does the bot work on more than one server?

One instance serves one server, the one in `DISCORD_SERVER_ID`. The assistant checks roles there, and every moderation command acts there. For another server, run another instance with its own Discord application.

### Can the bot work without n8n?

No. `N8N_WORKFLOW_URL` is required, and the bot does not start without it. Any workflow works as long as it accepts the bot's payload and answers `{ "response": "..." }`, so the model and its provider are your choice. See [N8N_INTEGRATION.md](N8N_INTEGRATION.md).

### What does it cost to run?

The bot, PostgreSQL and a self-hosted n8n are free software; you pay for the machine they run on. The bundled workflows use local models through Ollama, which costs nothing per message. With a hosted model you pay that provider per token.

### Can the bot be private, so nobody else can add it?

Yes. There is no public instance: you create your own Discord application. Turn **Public Bot** off in the Developer Portal and only you can add it to a server.

## Setup

### Where do I get the bot token?

In the [Discord Developer Portal](https://discord.com/developers/applications), open your application, go to **Bot** and click **Reset Token**. The token is shown once; copy it into `.env` as `DISCORD_TOKEN`, and never commit it.

### How do I find a role ID or the server ID?

Turn on Developer Mode in Discord (**User Settings → Advanced → Developer Mode**). Then right-click a role in **Server Settings → Roles** and choose **Copy Role ID**, or right-click the server and choose **Copy Server ID**. Role IDs go into `ALLOWED_ROLES_FOR_AI`, separated by commas.

### What if my token leaks?

Reset it in the Developer Portal (**Bot → Reset Token**): the old token stops working. Put the new one in `.env` and restart the bot.

## Running

### The bot does not start

1. A missing required setting stops the bot with `Missing required configuration:` and the setting's name.
2. Read the log: `docker compose logs discord-bot`, or `logs/combined.log` without Docker.
3. Without Docker, check that `npm ci` and `npm run build` have been run.
4. `bash scripts/test-bot.sh` checks the Node.js version, the dependencies and the type check.

### How do I run it on a server?

With Docker Compose, see [DOCKER_SETUP.md](DOCKER_SETUP.md). Without Docker, build it once and let systemd keep it running: [DEPLOYMENT_CHECKLIST.md](DEPLOYMENT_CHECKLIST.md#systemd) has the unit.

### What does `npm run dev` do?

It builds the bot and starts it, then builds and restarts it again whenever a file under `src/` changes. It uses Node's own watch mode.

## The assistant

### How does the assistant know the context?

In two ways:

1. The bot keeps the last 20 exchanges of each member for 24 hours and sends them to n8n with every message, as `conversationContext`.
2. The bundled workflow keeps its own memory per member in PostgreSQL, the last 20 messages, and uses that.

`/flushmemory` clears the bot's copy for the member who runs it, and the workflow's memory too when n8n keeps it in the bot's database. The assistant only sees the DM conversation, never the messages in server channels.

### Can I use ChatGPT or another hosted model?

Yes. In the n8n workflow, replace the Ollama model node with your provider's chat-model node and connect it to the agent's **Chat Model** input. The chat agent's model must support tool calling.

### Does the bot store conversations?

Yes, as described above: for 24 hours on the bot's side. An hourly job deletes older rows.

### How long can a message be?

A DM to the assistant can be up to 4000 characters. Discord limits a message to 2000 characters, so the bot splits longer answers.

### How often can I write?

Five messages a minute per member, `/code` included. The bot says how long to wait.

## Moderation

### Is moderation automatic?

The slash commands are manual. Two things are automatic:

- **Escalation**: 3 active warnings mute the member, and 100 warnings in total ban them (both configurable).
- **AI moderation**, if you turn it on: messages in the channels you enrol go to a second n8n workflow, which answers `allow`, `warn`, `timeout` or `delete`. See [AI_MODERATION.md](AI_MODERATION.md).

### Can I add more moderation commands?

Yes. Create a new file in `src/slashcommands/` following `kick.ts`, add its texts to the file of every language in `LANGUAGES` (`src/locales/`), and register it in `src/index.ts`.

### How long can a timeout be?

`/mute` takes a duration such as `30s`, `10m`, `2h` or `1d`, up to Discord's maximum of 28 days.

## Security and permissions

### Can the bot see private channels?

Only the channels its role may view. AI moderation analyses only the channels listed in `AI_MOD_INCLUDE_CHANNELS`. Keep the bot's permissions to those [SETUP.md](SETUP.md#invite-the-bot) lists.

### Can I keep the assistant from some members?

Yes. Put the roles that may use it in `ALLOWED_ROLES_FOR_AI`; everyone else gets the no-permission reply. With the variable empty, everyone may use it.

## Troubleshooting

### The bot answers slowly

- A local model has to be loaded first, so the first answer after a pause is the slowest.
- The n8n workflow itself is slow: open its execution in n8n.
- The model provider is slow or limits your requests.

The bot waits up to two minutes for an answer, and says so when it gives up.

### Slash commands do not work

1. Run them in a DM with the bot; in a server channel the bot only points you to DMs.
2. Restart the bot, which registers the commands with Discord at every start, and give Discord a few minutes.
3. Check that the bot was invited with the `applications.commands` scope.

### A DM does not reach n8n

The bot tells an unreachable n8n, a timeout, a missing workflow (404) and a wrong key (401 or 403) apart and replies accordingly. The table in [N8N_INTEGRATION.md](N8N_INTEGRATION.md#troubleshooting) lists the likely cause of each.

### "You don't have permission"

1. Check that you hold one of the roles in `ALLOWED_ROLES_FOR_AI`.
2. With the variable empty, everyone may use the assistant.
3. Check the role IDs: each one copied whole, separated by commas.

### The bot does not respond to anything

1. Check that the bot is online.
2. Check that **Message Content Intent** and **Server Members Intent** are on in the Developer Portal.
3. Read the log: `docker compose logs -f discord-bot`, or `tail -f logs/combined.log` without Docker.
4. Check that the bot may send messages in the channel.

## Monitoring

### How do I watch the bot?

```bash
# Health: 200 when the database answers, 503 otherwise
curl http://localhost:3000/health

# Live log (Docker)
docker compose logs -f discord-bot

# Live log, and errors only (without Docker)
tail -f logs/combined.log
tail -f logs/error.log
```

The optional dashboard shows the moderation actions and the AI's decisions; see [DASHBOARD.md](DASHBOARD.md).

### How do I find out why answers are slow?

1. Open the execution in n8n and see which node takes long.
2. Call the webhook with curl (examples in [N8N_INTEGRATION.md](N8N_INTEGRATION.md#testing-the-workflow)).
3. `/stats` shows the average response time.

## Getting help

### Where can I ask for help?

Search the [issues](https://github.com/whiteravens20/exemplar/issues) first. If nothing there helps, open a new one with the relevant log lines and your configuration without its secrets.

### How do I report a bug or suggest a feature?

Open an issue with the bug report or the feature request template. Security problems go through [SECURITY.md](../SECURITY.md), never a public issue.
