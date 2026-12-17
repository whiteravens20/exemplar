# Deployment checklist

What to check before the bot goes into production, and right after. How to set each item up is in [SETUP.md](SETUP.md) and [DOCKER_SETUP.md](DOCKER_SETUP.md).

## Before

### Discord

- [ ] Application created, and the bot token kept out of the repository
- [ ] **Server Members Intent** and **Message Content Intent** turned on, on the **Bot** page
- [ ] Bot invited with the `bot` and `applications.commands` scopes and the permissions in [SETUP.md](SETUP.md#invite-the-bot)
- [ ] Bot's role above the roles of the members it moderates and the roles it hands out
- [ ] Moderators hold the Discord permission of each command they will use (Kick Members, Ban Members, Timeout Members, Manage Roles)

### n8n

- [ ] Assistant workflow imported, its credentials set and the workflow active ([N8N_INTEGRATION.md](N8N_INTEGRATION.md))
- [ ] Webhook answered a test call with curl ([below](#the-n8n-workflow-does-not-answer)) with `{ "response": "..." }`
- [ ] Production webhook URL in `N8N_WORKFLOW_URL`
- [ ] With AI moderation: the moderation workflow imported and tested as well, and `AI_MODERATION_MODE=shadow` until its verdicts look right ([AI_MODERATION.md](AI_MODERATION.md#rollout-shadow--enforce))

### Environment

- [ ] `.env` created from `.env.example`
- [ ] `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_SERVER_ID` and `N8N_WORKFLOW_URL` set
- [ ] `N8N_API_KEY` set to the secret in the webhooks' Header Auth credential
- [ ] `DB_PASSWORD` set
- [ ] `ALLOWED_ROLES_FOR_AI` set, unless every member may use the assistant
- [ ] `MOD_LOG_CHANNEL_ID` set to a text channel where the bot holds View Channel, Send Messages and Embed Links, if the staff log should go to a channel ([STAFF_LOG.md](STAFF_LOG.md))
- [ ] `BOT_LANGUAGE` set to the server's language
- [ ] `WELCOME_DM_TEXT` set, in double quotes, if members who join for the first time should get a welcome DM ([WELCOME_DM.md](WELCOME_DM.md))
- [ ] `HARDCODED_MENTION_RESPONSE` and `RESTRICTED_RESPONSE` set, if the translated replies do not suit the server

### Without Docker

- [ ] Node.js and npm in the versions `engines` in `package.json` asks for
- [ ] `npm ci`, `npm run build` and `npm run migrate:up` run in the working directory
- [ ] `logs/` writable by the bot's user; otherwise the bot logs to the console only, and says so at startup

## Running it

### Docker Compose

```bash
docker compose up -d
docker compose logs -f discord-bot
```

Compose starts PostgreSQL, applies the migrations and starts the bot. The log files are in the `bot_logs` volume; they rotate on their own, 10 MB each, five kept. See [DOCKER_SETUP.md](DOCKER_SETUP.md).

### systemd

Build the bot and apply the migrations in its working directory first (`npm ci && npm run build && npm run migrate:up`). The bot reads `.env` from the directory it starts in. Then create `/etc/systemd/system/discord-bot.service`:

```ini
[Unit]
Description=Exemplar Discord bot
After=network.target

[Service]
Type=simple
User=your-user
WorkingDirectory=/path/to/exemplar
ExecStart=/usr/bin/node dist/index.js
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target
```

Enable and start it, then follow its log:

```bash
sudo systemctl enable --now discord-bot
sudo systemctl status discord-bot
sudo journalctl -u discord-bot -f
```

## After

### The bot

- [ ] Online in Discord, with no errors in the startup log
- [ ] Its status changes every five minutes
- [ ] `curl http://localhost:3000/health` answers 200 with `"database": "connected"`

### The assistant

- [ ] A mention in a server channel gets the reply that points to DMs
- [ ] A DM from a member with an allowed role gets an answer from n8n
- [ ] With `ALLOWED_ROLES_FOR_AI` set, a DM from a member without one gets the no-permission reply (or `RESTRICTED_RESPONSE`)

### Moderation

Run these in a DM with the bot, against a test account:

```
/help
/warn user:<user> reason:<text>
/mute user:<user> duration:10m reason:<text>
/unmute user:<user>
/kick user:<user> reason:<text>
/ban user:<user> reason:<text>
/unban user_id:<id>
```

- [ ] Each action reaches the test account (a DM where the action sends one) and the server
- [ ] Each one appears in the mod-log channel, if `MOD_LOG_CHANNEL_ID` is set
- [ ] A role given and a timeout set in Discord itself appear there as well, ending with *Done in Discord, not by this bot*
- [ ] The startup log has no warning starting with `Staff log:`

### Logs

```bash
# Docker Compose
docker compose logs --tail 20 discord-bot
docker compose exec discord-bot ls -la logs/

# Without Docker
ls -lah logs/
tail -20 logs/combined.log
```

## Keeping it running

- [ ] The health port is reachable only from where it is needed: Docker Compose publishes it on the host's `127.0.0.1` ([another host](DOCKER_SETUP.md#reaching-the-health-endpoints-from-another-host)), while the bot started without Docker listens on every interface
- [ ] The database is backed up: it holds the warnings, the reaction-role bindings and the staff log
- [ ] `logs/error.log`, or `docker compose logs discord-bot`, read after every change and now and then
- [ ] New releases applied, after reading their notes

## Troubleshooting

### The bot does not connect

1. Check `DISCORD_TOKEN` in `.env`; after a reset in the Developer Portal the old token stops working.
2. Read the log: `docker compose logs --tail 20 discord-bot`, or `tail -20 logs/error.log`.
3. `bash scripts/test-bot.sh` checks the Node.js version, the dependencies and the type check.
4. Check that the Server Members and Message Content intents are on.

### The n8n workflow does not answer

Call the webhook as the bot does:

```bash
curl -X POST "$N8N_WORKFLOW_URL" \
  -H "Content-Type: application/json" \
  -H "X-API-Key: $N8N_API_KEY" \
  -d '{"userId":"test-user","userName":"tester","message":"test","serverId":"0","mode":"chat","timestamp":"2026-01-01T00:00:00Z","platform":"discord"}'
```

It should answer `{ "response": "..." }`. If not, look at the execution in n8n's **Executions** view, check that the workflow is active, and that the URL is the production one. [N8N_INTEGRATION.md](N8N_INTEGRATION.md#troubleshooting) lists the likely cause of each error the bot reports.

### Commands do not work

1. Restart the bot: it registers its slash commands with Discord at every start (`docker compose restart discord-bot`, or `sudo systemctl restart discord-bot`).
2. Run the command in a DM with the bot: in a server channel it only points you to DMs.
3. Check the permissions: the bot needs those in [SETUP.md](SETUP.md#invite-the-bot) and a role above the member it acts on, and the moderator needs the matching Discord permission.
