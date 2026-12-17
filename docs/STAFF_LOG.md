# Staff log

The staff log tells the server's staff what happens to members: what the bot does, and what people, other bots and AutoMod do in Discord itself. Every entry goes to the dashboard's event log ([DASHBOARD.md](DASHBOARD.md)) and, when `MOD_LOG_CHANNEL_ID` is set, to that channel as an embed.

## What it logs

| Entry | Comes from |
| --- | --- |
| Moderation through the bot: `/warn`, `/mute`, `/unmute`, `/kick`, `/ban`, `/unban`, the warning escalation and AI moderation, with the moderator and the reason | The bot, as it acts |
| AI moderation verdicts in shadow mode ([AI_MODERATION.md](AI_MODERATION.md)) | The bot |
| Each role granted or removed through a reaction, each one the bot could not change and why, and each reaction-role binding added, removed or dropped ([REACTION_ROLES.md](REACTION_ROLES.md)) | The bot |
| `/flushdb` | The bot |
| A member who joined, with the age of their account | Discord's member events |
| A member who left: on their own, or kicked, banned or pruned, by whom and why, with the roles they held and when they joined | Discord's member events and the server's audit log |
| Roles given or taken by a person, another bot or an integration | The audit log |
| A timeout set or lifted | The audit log |
| A nickname changed by someone other than the member | The audit log |
| A ban of someone who was not a member, and an unban | The audit log |
| A prune: who ran it, how many members it removed and after how many days of inactivity | The audit log |
| A message deleted by someone other than its author, and messages deleted in bulk | The audit log |
| What AutoMod did: a message blocked or flagged or a member timed out, with the rule, and a member quarantined | The audit log |

An entry read from the audit log names the person or bot who did it and ends with *Done in Discord, not by this bot*. In the dashboard it has `"source": "discord"` in its metadata and the event type of the bot's own action where there is one: a timeout is `mute`, a lifted one `unmute`, a deleted message `delete`, a role change `role_grant` or `role_revoke`. Nicknames, prunes and AutoMod have types of their own: `nickname`, `prune` and `automod`. Joins are `member_join`.

What the bot does itself is logged once, when it acts, and not again from the audit log. A banned member gets one entry, their departure, which names the ban. A member's own nickname and voice moderation (server mute and deafen, moving and disconnecting members) are not logged.

## What it needs

- **`MOD_LOG_CHANNEL_ID`**: a text channel of the server in `DISCORD_SERVER_ID` in which the bot holds View Channel, Send Messages and Embed Links. Every entry is an embed, and Discord refuses it without Embed Links. An announcement channel, a thread or a forum is not used. Without the variable the entries go to the dashboard only.
- **View Audit Log** on the server. Discord sends new audit-log entries only to a bot that holds it. Without it, nothing done in Discord itself is logged, and a departure says it could not tell why the member left.

At startup the bot checks both and writes a warning starting with `Staff log:` to its log for each one that is missing.

## Limits

These come from Discord:

- When someone deletes several messages of the same member in the same channel within a short time, Discord adds them to the first audit-log entry and sends no event for the rest. The log shows the first one.
- A prune's audit-log entry names nobody, so the bot matches it to departures by time. A member who leaves within 15 seconds of a prune is logged as pruned, even one who left on their own, and in a large prune a member removed long before the entry was written may be logged as having left.
- Discord keeps its audit log for 45 days. The dashboard keeps its entries for 90.
- At the start, and whenever the bot has to sign in to Discord again, Discord tells it only about itself and members in voice channels. The bot then loads the member list and writes `Member list loaded` to its log. A member who leaves before the list is in is logged without their roles and the date they joined. If the list could not be loaded, the log says `Member list not loaded`, and members the bot has not heard from since are logged the same way when they leave.
