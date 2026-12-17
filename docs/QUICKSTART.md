# Quick start

The shortest path to a running bot, as commands. [SETUP.md](SETUP.md) explains each step.

Before you start you need a Discord application with a bot token and the bot invited to your server ([SETUP.md](SETUP.md)), and an n8n instance with the assistant workflow imported and active ([N8N_INTEGRATION.md](N8N_INTEGRATION.md)).

## With Docker

```bash
git clone https://github.com/whiteravens20/exemplar.git
cd exemplar
cp .env.example .env
```

In `.env`, fill in at least:

```env
DISCORD_TOKEN=your_token_here
DISCORD_CLIENT_ID=your_application_id
DISCORD_SERVER_ID=your_server_id
N8N_WORKFLOW_URL=https://your-n8n.example.com/webhook/...
# The secret the webhook's Header Auth credential holds (openssl rand -hex 32)
N8N_API_KEY=your_shared_secret
# Role IDs allowed to use the assistant; empty lets everyone use it
ALLOWED_ROLES_FOR_AI=
# Docker Compose only needs the database password; the rest has defaults
DB_PASSWORD=change_me_in_production
```

Then start it and ask for its health:

```bash
docker compose up -d
curl http://localhost:3000/health
```

Compose starts PostgreSQL, applies the migrations and starts the bot. Once the database answers, `/health` returns 200:

```json
{
  "status": "ok",
  "uptime": 12.3,
  "timestamp": "2026-02-16T10:30:00.000Z",
  "database": "connected"
}
```

## Without Docker

You need Node.js and npm in the versions `engines` in [`package.json`](../package.json) asks for, and PostgreSQL 14 or newer with a database and a user for the bot. On Debian or Ubuntu, for example:

```bash
sudo apt install postgresql
sudo -u postgres createuser --pwprompt bot_user
sudo -u postgres createdb --owner=bot_user discord_bot
```

Then install the bot:

```bash
git clone https://github.com/whiteravens20/exemplar.git
cd exemplar
npm ci
cp .env.example .env
```

Fill in the Discord and n8n values as above, and the database connection:

```env
DB_HOST=localhost
DB_PORT=5432
DB_NAME=discord_bot
DB_USER=bot_user
DB_PASSWORD=the_password_you_chose
```

Build it, create the tables and start it:

```bash
npm run build
npm run migrate:up
npm start
```

## Check that it works

- Mention the bot in a server channel: it replies that you can DM it.
- Send it a DM, from a member with one of the `ALLOWED_ROLES_FOR_AI` roles if you set any: the message goes to n8n and the answer comes back.
- In the same DM, `/help` lists the commands you may use. All of them are in the README's [command table](../README.md#commands).

## When it does not work

- **The bot stays offline.** Read the log: `docker compose logs discord-bot`, or `logs/combined.log` without Docker. A missing required setting stops the bot at startup with `Missing required configuration:` and the setting's name, such as `discord.token`.
- **`/health` answers 503.** The bot cannot reach its database and runs on in-memory state. Under Compose, read `docker compose logs postgres`; without Docker, try the `DB_*` values with `psql -h localhost -U bot_user -d discord_bot`.
- **A DM gets an error back.** The reply says whether n8n could not be reached, took too long, has no such workflow or refused the key; [N8N_INTEGRATION.md](N8N_INTEGRATION.md#troubleshooting) lists the likely cause of each.
- **Slash commands do not show.** The bot registers them with Discord at every start, and Discord can take a few minutes to show them. They run in DMs with the bot; in a server channel the bot only points you to DMs.

[FAQ.md](FAQ.md) has more, and [DEPLOYMENT_CHECKLIST.md](DEPLOYMENT_CHECKLIST.md) what to check before the bot goes into production.
