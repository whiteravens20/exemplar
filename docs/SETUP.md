# Setting up Exemplar

Exemplar is self-hosted and serves a single server. You create your own Discord application and run one instance for one server; there is no public bot. The application is installed to your server, and every moderation command acts on the server in `DISCORD_SERVER_ID`.

This page goes through the Discord application, n8n and the environment. [QUICKSTART.md](QUICKSTART.md) has the same path as bare commands.

## Create the Discord application

1. In the [Discord Developer Portal](https://discord.com/developers/applications), click **New Application**, give it a name, accept the terms and create it.
2. On the **Bot** page, under **Token**, click **Reset Token** and copy the token. It is shown only once, and it goes into `DISCORD_TOKEN`.
3. On the same page, under **Privileged Gateway Intents**, turn on **Server Members Intent** and **Message Content Intent**. Without them the bot cannot check roles or read messages.
4. On **General Information**, copy the **Application ID**: it goes into `DISCORD_CLIENT_ID`.

## Invite the bot

1. Open **OAuth2 → URL Generator** and tick the scopes `bot` and `applications.commands`.
2. Tick the permissions the bot uses:

   | Permission                                                      | What for                                                                            |
   | --------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
   | Send Messages, Read Message History, Read Messages/View Channels | Replies in channels, the mod-log channel, the messages of reaction-role bindings   |
   | Embed Links                                                     | The entries in the mod-log channel, which are embeds                                |
   | Add Reactions                                                   | Adding a binding's emoji to its message ([REACTION_ROLES.md](REACTION_ROLES.md))    |
   | Manage Roles                                                    | Granting and removing reaction roles                                                |
   | View Audit Log                                                  | Why members leave, and what staff do in Discord ([STAFF_LOG.md](STAFF_LOG.md))      |
   | Kick Members, Ban Members, Timeout Members                      | The moderation commands and the warning escalation                                  |
   | Manage Messages                                                 | Only for AI moderation, to delete messages ([AI_MODERATION.md](AI_MODERATION.md))   |

3. Open the generated URL in your browser and add the bot to your server.
4. In **Server Settings → Roles**, keep the bot's role above the roles of the members it should moderate and above the roles it hands out.

## Find the IDs

Turn on Developer Mode in Discord (**User Settings → Advanced → Developer Mode**). Then:

- **Server ID**, for `DISCORD_SERVER_ID`: right-click the server and choose **Copy Server ID**.
- **Role IDs**, for `ALLOWED_ROLES_FOR_AI`: in **Server Settings → Roles**, right-click a role and choose **Copy Role ID**.

With `ALLOWED_ROLES_FOR_AI` empty, every member may use the assistant.

## Set up n8n

The repository ships a ready workflow for the assistant. In n8n, use **Workflows → Import from File** with [`assistant-workflow.n8n.json`](assistant-workflow.n8n.json), set its credentials, activate it and copy the webhook's **Production URL** into `N8N_WORKFLOW_URL`. [N8N_INTEGRATION.md](N8N_INTEGRATION.md) walks through each step, and [AI_MODERATION.md](AI_MODERATION.md) does the same for the optional moderation workflow.

To build your own workflow instead, start it with a **Webhook** trigger (POST) and end it with a **Respond to Webhook** node. The bot sends:

```json
{
  "userId": "123456789",
  "userName": "username",
  "message": "hello",
  "serverId": "987654321",
  "mode": "chat",
  "timestamp": "2026-02-02T10:30:00.000Z",
  "platform": "discord",
  "conversationContext": []
}
```

`mode` is `chat` for a plain DM and `code` for the `/code` command, and `conversationContext` holds the member's recent exchanges with the bot. The workflow answers with:

```json
{
  "response": "Your response to the user"
}
```

## Fill in the environment

```bash
cp .env.example .env
```

The bot does not start without these four:

| Variable            | Value                                         |
| ------------------- | --------------------------------------------- |
| `DISCORD_TOKEN`     | The bot token                                 |
| `DISCORD_CLIENT_ID` | The Application ID                            |
| `DISCORD_SERVER_ID` | The server ID                                 |
| `N8N_WORKFLOW_URL`  | The Production URL of the assistant's webhook |

Most installations set these as well:

| Variable               | Value                                                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `N8N_API_KEY`          | A random secret (`openssl rand -hex 32`), sent as `X-API-Key`; the same value as the webhooks' Header Auth credential         |
| `DB_PASSWORD`          | The database password. The other `DB_*` values default to `localhost`, `5432`, `discord_bot` and `bot_user`                   |
| `ALLOWED_ROLES_FOR_AI` | Comma-separated IDs of the roles that may use the assistant; empty lets everyone use it                                       |
| `BOT_LANGUAGE`         | The language the bot writes to Discord in: `en` (the default) or `pl`; see [I18N.md](I18N.md)                                 |
| `MOD_LOG_CHANNEL_ID`   | A text channel for the staff log; what it gets is in [STAFF_LOG.md](STAFF_LOG.md)                                             |
| `RULES_TEXT`           | What `/rules` shows                                                                                                           |
| `WELCOME_DM_TEXT`      | The DM for members who join for the first time, in double quotes; see [WELCOME_DM.md](WELCOME_DM.md)                          |

Everything else, from AI moderation and the dashboard to the reply texts and the database connection, is described next to its variable in [`.env.example`](../.env.example).

## Start the bot

With Docker Compose, which also starts PostgreSQL and applies the migrations ([DOCKER_SETUP.md](DOCKER_SETUP.md)):

```bash
docker compose up -d
```

Without Docker, with PostgreSQL running and the `DB_*` values set:

```bash
npm ci
npm run build
npm run migrate:up
npm start
```

For development, `npm run dev` instead of `npm start` rebuilds and restarts the bot whenever something under `src/` changes. The bot registers its slash commands with Discord at every start.

## Check that it works

1. Mention the bot in a server channel: it replies that you can DM it, or with `HARDCODED_MENTION_RESPONSE` if you set it.
2. Send it a DM, as a member allowed to use the assistant: the message goes to n8n and the answer comes back.
3. In the same DM, `/help` lists the commands you may use.
4. Read the log: `docker compose logs discord-bot`, or `logs/combined.log` without Docker.

## Keeping it safe

- Never commit `.env`: it holds the bot token, the n8n secret and the database password.
- Set `ALLOWED_ROLES_FOR_AI` to keep the assistant to the roles you choose.
- [SECURITY.md](../SECURITY.md) lists what the bot guarantees and what it does not protect against, and [DEPLOYMENT_CHECKLIST.md](DEPLOYMENT_CHECKLIST.md) what to check before it goes into production.

## Troubleshooting

### The bot does not connect

- Check `DISCORD_TOKEN`; after a reset in the Developer Portal the old token stops working.
- Check that the bot is on your server, with the permissions above.
- Read the log: `docker compose logs -f discord-bot`, or `tail -f logs/combined.log` without Docker.

### Commands do not work

- Run them in a DM with the bot; in a server channel the bot only points you to DMs.
- Check that the bot was invited with the `applications.commands` scope.
- Give Discord a few minutes after the bot starts to show its commands.

### A DM does not reach n8n

- Check `N8N_WORKFLOW_URL` and `N8N_API_KEY`.
- With `ALLOWED_ROLES_FOR_AI` set, check that the member holds one of those roles.
- Look in n8n's **Executions** view for a run of the workflow.
- Check that the Message Content intent is on.

## Further reading

- [discord.js documentation](https://discord.js.org/)
- [n8n documentation](https://docs.n8n.io/)
- [Discord developer documentation](https://discord.com/developers/docs)
