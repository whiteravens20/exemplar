# Project structure

How the code is laid out, how a message moves through it, and where to add to it.

## Layout

```
exemplar/
├── README.md                  # What the bot is, how to try it, and the way into these docs
├── CONTRIBUTING.md            # Contribution guidelines
├── CODE_OF_CONDUCT.md         # Community guidelines
├── SECURITY.md                # Reporting a vulnerability, and the security checklist
├── LICENSE                    # MIT License
├── package.json               # Dependencies and scripts
├── tsconfig.json              # TypeScript configuration
├── vitest.config.ts           # Vitest configuration
├── eslint.config.mjs          # ESLint and typescript-eslint configuration
├── .env.example               # Every variable the bot reads, with comments
├── docker-compose.yml         # The bot and PostgreSQL
├── Dockerfile                 # The bot's image (multi-stage)
├── start.sh                   # Install, build and start without Docker
│
├── .github/                   # Workflows, Dependabot, issue and pull request templates, CICD.md
│
├── docs/                      # Documentation
│   ├── QUICKSTART.md          # The shortest path to a running bot
│   ├── SETUP.md               # Discord application, n8n and environment
│   ├── N8N_INTEGRATION.md     # The assistant workflow and its payload
│   ├── AI_MODERATION.md       # AI moderation setup and rollout
│   ├── REACTION_ROLES.md      # Reaction roles
│   ├── DASHBOARD.md           # Logging dashboard
│   ├── I18N.md                # Bot language and translations
│   ├── DATABASE.md            # Schema, retention, migrations
│   ├── DOCKER_SETUP.md        # Docker deployment
│   ├── DEPLOYMENT_CHECKLIST.md # Production checklist
│   ├── PROJECT_STRUCTURE.md   # This file
│   ├── FAQ.md                 # Common questions
│   ├── assistant-workflow.n8n.json  # Importable n8n assistant workflow
│   ├── moderation-workflow.n8n.json # Importable n8n moderation workflow
│   └── img/                   # The logo
│
├── migrations/                # Database migrations, applied in order
│   ├── 001_initial_schema.sql    # Users, conversations, rate limits, warnings
│   ├── 002_cleanup_functions.sql # Cleanup stored procedures
│   ├── 003_analytics_schema.sql  # Analytics tables
│   ├── 004_ai_mod_mutes.sql      # Mutes applied by the warning escalation
│   ├── 005_dashboard_logs.sql    # Moderation event log for the dashboard
│   ├── 006_reaction_roles.sql    # Reaction-role bindings
│   ├── 007_atomic_get_or_create_user.sql # Concurrency-safe user upsert
│   └── 008_timestamps_with_time_zone.sql # Times stored with a time zone
│
├── scripts/                   # Utility scripts
│   ├── copy-assets.mjs        # Copies the dashboard page and the locales into dist/
│   ├── dev.mjs                # Builds and starts the bot for `npm run dev`
│   ├── docker-entrypoint.sh   # Docker startup: wait for the database, migrate
│   ├── test-bot.sh            # Checks Node.js, the dependencies and the type check
│   ├── verify-dm-config.sh    # Checks the DM-related settings in the code and logs
│   ├── seed-test-data.sh      # Test data seeder
│   └── create-release-package.sh # Release packager
│
├── tests/                     # Unit tests (Vitest), one file per module
│
├── logs/                      # Log files (gitignored)
│   ├── combined.log           # All logs
│   └── error.log              # Errors only
│
└── src/
    ├── index.ts               # Entry point: client, commands, events, servers, jobs
    │
    ├── types/                 # Shared TypeScript types
    │   ├── index.ts           # Barrel exports
    │   ├── config.ts          # BotConfig interfaces
    │   ├── database.ts        # Database model interfaces
    │   ├── discord.ts         # BotEvent, SlashCommand, Client augmentation
    │   └── n8n.ts             # n8n webhook contracts
    │
    ├── api/                   # HTTP
    │   ├── server.ts          # Health endpoints
    │   └── dashboard/         # Logging dashboard (opt-in)
    │       ├── server.ts      # Routes and API
    │       ├── oauth.ts session.ts rbac.ts http-helpers.ts  # Sign-in and access
    │       └── public/        # The page: index.html, app.js, styles.css
    │
    ├── db/                    # Database layer
    │   ├── connection.ts      # PostgreSQL connection pool and reconnection
    │   └── repositories/      # Data access
    │       ├── analytics-repository.ts       # Usage analytics
    │       ├── conversation-repository.ts    # Conversation history
    │       ├── rate-limit-repository.ts      # Rate limiting
    │       ├── warning-repository.ts         # Warnings
    │       ├── ai-mod-mute-repository.ts     # Mutes from the warning escalation
    │       ├── moderation-log-repository.ts  # The dashboard's event log
    │       └── reaction-role-repository.ts   # Reaction-role bindings
    │
    ├── jobs/                  # Background jobs
    │   ├── database-cleanup.ts    # Hourly cleanup
    │   └── mute-reconciliation.ts # Hourly check of escalation mutes
    │
    ├── scripts/
    │   └── migrate.ts         # Migration runner (npm run migrate:up)
    │
    ├── slashcommands/         # Slash commands (run in DMs)
    │   ├── shared.ts          # Command resolution and permission checks
    │   ├── kick.ts ban.ts unban.ts          # Moderation
    │   ├── mute.ts unmute.ts warn.ts        # Moderation
    │   ├── help.ts rules.ts code.ts flushmemory.ts  # Members
    │   ├── warnings.ts stats.ts flushdb.ts  # Members and admins
    │   └── reactionrole.ts    # Reaction-role bindings (Manage Roles)
    │
    ├── events/                # Event handlers
    │   ├── ready.ts           # Startup and the rotating status
    │   ├── messageCreate.ts   # Messages and DMs
    │   ├── interactionCreate.ts  # Slash commands and autocomplete
    │   ├── messageReactionAdd.ts messageReactionRemove.ts  # Reaction roles
    │   ├── messageDelete.ts messageDeleteBulk.ts guildRoleDelete.ts  # Reaction-role cleanup
    │   ├── guildMemberAdd.ts guildMemberRemove.ts  # Members who join and leave: the staff log and the welcome DM
    │   ├── guildAuditLogEntryCreate.ts  # What staff, other bots and AutoMod do, for the staff log
    │   ├── guildAvailable.ts  # The member list, so departures show roles and join date, and the reaction-role check a start without the server put off
    │   └── error.ts           # Error handling
    │
    ├── utils/                 # Utilities
    │   ├── logger.ts          # Winston logger
    │   ├── i18n.ts            # Translations (i18next, BOT_LANGUAGE)
    │   ├── n8n-client.ts      # n8n webhook calls and their retries
    │   ├── permissions.ts     # Allowed roles, moderator or admin
    │   ├── rate-limiter.ts    # Rate limiting
    │   ├── message-splitter.ts   # Splitting answers at Discord's 2000 characters
    │   ├── token-estimator.ts    # Token counting
    │   ├── moderation-actions.ts # Shared moderation action layer
    │   ├── ai-moderation.ts      # AI moderation: queue, verdicts, enforcement
    │   ├── concurrency-limiter.ts # Limits simultaneous moderation requests
    │   ├── reaction-roles.ts     # Reaction-role parsing, checks, index
    │   ├── reaction-role-manager.ts # Reaction-role runtime
    │   ├── admin-log.ts          # Staff log entries besides moderation
    │   ├── member-departure.ts   # Left, kicked, banned or pruned, from the audit log
    │   ├── staff-actions.ts      # What the staff log takes from an audit-log entry
    │   ├── welcome-dm.ts         # The DM for members who join
    │   └── stats-embed.ts        # Statistics embed formatting
    │
    ├── config/                # Configuration
    │   ├── config.ts          # Reads and validates the environment
    │   └── bot-statuses.ts    # The bot's activity statuses
    │
    └── locales/               # User-facing texts, one file per language
        ├── en.json            # English (fallback)
        └── pl.json            # Polish
```

## How a message moves through the bot

`src/index.ts` creates the Discord client, loads the slash commands and registers them with Discord, attaches the event handlers, and starts the health server, the dashboard when it is enabled, and the hourly jobs.

A message in a server channel reaches `src/events/messageCreate.ts`. When AI moderation is on and the channel is enrolled, the message goes to `src/utils/ai-moderation.ts` first, which queues it for the moderation workflow and carries out the verdict through the action layer. If the message mentions the bot, the bot answers with the mention response.

A DM takes the other branch of the same handler. The member's role, the rate limit and the length are checked there; the recent conversation comes from the conversation repository, and the message goes to n8n through `src/utils/n8n-client.ts`, which retries a call that got no answer or a server error, but not one that timed out. When the call fails for good, the handler tells the member which kind of failure it was. The answer is split by `src/utils/message-splitter.ts`, sent back, and saved with the analytics.

A slash command reaches `src/events/interactionCreate.ts`, which runs it only in a DM and hands it to its module in `src/slashcommands/`. A moderation command checks the moderator's permission and the role hierarchy in `src/slashcommands/shared.ts`, then acts through `src/utils/moderation-actions.ts`, the same layer AI moderation uses: it DMs the member where the action calls for it, acts on the server and writes the entry to the mod-log channel and the dashboard's event log.

A reaction on a bound message reaches `src/utils/reaction-role-manager.ts` through the reaction handlers, which grant or remove the role, or DM the reply of a command.

## Where each feature lives

| Feature          | Code                                                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| The assistant    | `src/events/messageCreate.ts`, `src/utils/n8n-client.ts`, `src/db/repositories/conversation-repository.ts`                  |
| Slash commands   | `src/slashcommands/`, dispatched by `src/events/interactionCreate.ts`                                                       |
| Moderation       | `src/utils/moderation-actions.ts`; permission checks in `src/slashcommands/shared.ts` and `src/utils/permissions.ts`        |
| AI moderation    | `src/utils/ai-moderation.ts`, `src/utils/concurrency-limiter.ts`, `src/jobs/mute-reconciliation.ts`; see [AI_MODERATION.md](AI_MODERATION.md) |
| Reaction roles   | `src/utils/reaction-roles.ts`, `src/utils/reaction-role-manager.ts`, `src/slashcommands/reactionrole.ts`; see [REACTION_ROLES.md](REACTION_ROLES.md) |
| Staff log        | `src/utils/admin-log.ts`, `src/utils/member-departure.ts`, `src/utils/staff-actions.ts`, `src/events/guildMemberAdd.ts`, `src/events/guildMemberRemove.ts`, `src/events/guildAuditLogEntryCreate.ts`, `src/events/guildAvailable.ts`; see [STAFF_LOG.md](STAFF_LOG.md) |
| Welcome DM       | `src/utils/welcome-dm.ts`, `src/events/guildMemberAdd.ts`; see [WELCOME_DM.md](WELCOME_DM.md)                               |
| Health endpoints | `src/api/server.ts`: `/health` and `/ready` answer 503 while the database is unreachable, `/alive` always answers 200       |
| Dashboard        | `src/api/dashboard/`; see [DASHBOARD.md](DASHBOARD.md)                                                                       |
| Database         | `src/db/connection.ts`, `src/db/repositories/`, `migrations/`, the hourly cleanup in `src/jobs/database-cleanup.ts`; see [DATABASE.md](DATABASE.md) |
| Rate limiting    | `src/utils/rate-limiter.ts`: five messages a minute per member, kept in the database with an in-memory fallback            |
| Translations     | `src/utils/i18n.ts`, `src/locales/`; see [I18N.md](I18N.md)                                                                 |
| Logging          | `src/utils/logger.ts`: the console, `logs/combined.log` and `logs/error.log`, 10 MB per file and five files kept; `LOG_LEVEL` sets the level. If `logs/` is not writable, the bot logs to the console only and says so at startup |

## Configuration

Settings come from, in this order:

1. Environment variables
2. The `.env` file, which does not override a variable that is already set
3. The defaults in `src/config/config.ts`

`.env.example` documents every variable; it is a template and is never read. `src/config/config.ts` stops the bot at startup when a required one is missing.

## Dependencies

Versions are pinned in `package.json`.

| Package                                       | Purpose                               |
| --------------------------------------------- | ------------------------------------- |
| discord.js                                    | Discord API                           |
| axios                                         | Calls to the n8n webhooks             |
| pg                                            | PostgreSQL driver                     |
| express                                       | The health endpoints and the dashboard |
| express-rate-limit                            | The dashboard's rate limits           |
| i18next                                       | Translations                          |
| winston                                       | Logging                               |
| dotenv                                        | Loading `.env`                        |
| typescript, vitest, eslint, typescript-eslint | Build, tests, linting                 |

## Scripts

```bash
npm start               # Run the built bot (node dist/index.js)
npm run build           # Compile TypeScript to dist/ and copy the dashboard page and the locales
npm run dev             # Build and start, then rebuild and restart on every change under src/
npm run watch           # Compile on every change, without starting the bot
npm run typecheck       # Type-check without emitting
npm test                # Run the tests once (Vitest); npm run test:all does the same
npm run test:watch      # Run the tests on every change
npm run lint            # ESLint with typescript-eslint over src/
npm run lint:fix        # The same, applying fixes
npm run migrate:up      # Apply pending migrations (needs a build)
npm run migrate:down    # Forget the last migration: removes its tracking row, the schema stays
npm run db:seed         # Seed test data
npm run release-package # Create a release package
```

## Adding to it

### A command

1. Create a file in `src/slashcommands/` that implements `SlashCommand` from `src/types/discord.ts`.
2. Add its texts to the file of every language in `LANGUAGES` (`src/locales/`), and read them with `t()`.
3. Import it and add it to the command list in `src/index.ts`.

### An event

1. Create a file in `src/events/` that implements `BotEvent` from `src/types/discord.ts`.
2. Import it and add it to the event list in `src/index.ts`.

### Texts

Edit `src/locales/<language>.json` ([I18N.md](I18N.md)). `HARDCODED_MENTION_RESPONSE` and `RESTRICTED_RESPONSE` in `.env` override those two replies.

## Limits and timings

- **Rate limit**: five messages a minute per member, `/code` included, kept in the database
- **n8n timeout**: two minutes for the assistant, five minutes for AI moderation
- **AI moderation**: at most `AI_MOD_MAX_CONCURRENT` requests at once (two by default); the rest wait
- **Status**: the bot's activity status changes every five minutes
- **DMs**: handled asynchronously, with a typing indicator while n8n works
- **Database pool**: 10 connections (`DB_MAX_CONNECTIONS`)
- **Cleanup and mute reconciliation**: hourly

## Debugging

```bash
# Watch the log, or only the errors
tail -f logs/combined.log
tail -f logs/error.log

# Type check
npm run typecheck

# The n8n calls and the database in the log
grep "n8n" logs/combined.log
grep "Database" logs/combined.log

# Health, and the database connection by hand
curl http://localhost:3000/health
psql -h localhost -U bot_user -d discord_bot

# Under Docker Compose
docker compose logs -f discord-bot
docker compose logs -f postgres
```

What the bot guarantees and what it does not protect against is in [SECURITY.md](../SECURITY.md).
