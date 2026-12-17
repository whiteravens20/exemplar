# Welcome DM

With `WELCOME_DM_TEXT` set, the bot sends a DM to each member who joins the server for the first time: a greeting, and whatever helps them find their way around, such as the channels to read first. It is off while the variable is empty.

## What the member gets

An embed with the title *👋 Welcome to* and the server's name, your text, and the footer *Automated message*. The title and the footer are in the bot's language ([I18N.md](I18N.md)); your text is used as you write it. In it:

| Write | Becomes |
| --- | --- |
| `{user}` | A mention of the member |
| `{server}` | The server's name |
| `\n` | A new line |

Keep the text in double quotes in `.env`. Without them a `#`, such as the one in a channel mention, can cut the text short:

```env
WELCOME_DM_TEXT="Hi {user}, welcome to {server}!\nStart with the rules in <#123456789012345678>."
```

Discord takes at most 4096 characters in an embed. A longer text, counted with the mention and the server's name filled in, is cut off, and the bot says so at startup with a warning starting with `Welcome DM:`.

## Who gets it, and when

- Each member as they join. Discord marks a member who has left the server and come back, and they get no second welcome. Bots get none.
- At most 5 a minute. When more members join within a minute, as in a raid, the rest get no welcome, and the bot writes `Welcome DM skipped` to its log for each. Discord warns that a bot opening many DMs in a short time may be rate limited or blocked from opening new ones, and the bot needs DMs for its moderation notices as well.
- A member who does not take DMs from server members does not get it, and the bot writes `Welcome DM not delivered` to its log. The staff log is not told.

A member who replies talks to the AI assistant, as in any DM with the bot. With `ALLOWED_ROLES_FOR_AI` set, a new member without one of those roles gets the `RESTRICTED_RESPONSE` reply.

The dashboard's Config page shows whether the welcome is set up (`welcomeDmConfigured`).
