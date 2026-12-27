# Loft: let Ari find a chat and send a message

A request from the Ari project to Loft. Ari is Keith's open-source voice assistant
(`~/LocalCode/keithvassallomt/Ari`); its Linux app is `ari-desktop` (Rust, GTK). This
document says what Ari needs from Loft and nothing about how Ari uses it internally.

## Why

Ari has a Messages skill: "WhatsApp Gail I'm running late". On a phone it hands the
message to the messaging app. On Linux there is nothing to hand it to: Slack and
Messenger accept no link that names a person or carries text, WhatsApp has no app, and
Ari's own Matrix sending can't write to encrypted rooms.

Loft already holds the signed-in pages and already knows how to open one conversation
in each (`src/preload/conversation/`). Ari needs three more things from it:

1. **Find**: turn a spoken name into the conversations it could mean.
2. **Compose**: open one of them with the message typed, for the user to send.
3. **Send**: type the message and send it, with no one touching Loft.

One rule sits above everything else here: **a message sent to the wrong person can't be
taken back.** Every doubtful case must end with nothing sent and Loft saying so.

## The interface

A new D-Bus interface, `chat.loft.Messaging`, on the existing root object
`/chat/loft/Loft` of the bus name `chat.loft.Loft`. If per-account objects suit Loft
better, that is fine: say so in the hand-back and keep the same members.

| Member | Signature | Meaning |
|---|---|---|
| `Version` (property, read) | `u` | `1`. Raised when a member changes meaning. |
| `Enabled` (property, read) | `b` | Whether the user has switched this on (see Permission). Emits `PropertiesChanged`. |
| `ListAccounts()` | `→ a(sssas)` | One entry per installed account: `id`, `kind`, `name`, `can`. |
| `Find(account, query)` | `ss → a(sss)b` | Matching conversations, and whether the list is complete. |
| `Compose(account, key, text)` | `sss → ()` | Open the chat with the text typed, show it, don't send. |
| `Send(account, key, text)` | `sss → ()` | Send the text. Returns only when the message is seen in the chat. |

- `account` is Loft's instance id (`whatsapp`, `whatsapp-2`). `kind` is the registry kind
  (`whatsapp`, `messenger`, `slack`, `telegram`, `element`, `talk`). `name` is the user's
  name for the account.
- `can` lists what this kind supports today, from `"find"`, `"compose"`, `"send"`. Ari
  reads it before it promises the user anything.
- `key` is the conversation key bubbles already use (WhatsApp jid, Slack conversation
  id, and so on). Ari treats it as opaque, uses it within a few minutes of the `Find`
  that returned it, and never stores it.
- `Enabled` and `ListAccounts` always answer. `Find`, `Compose` and `Send` need
  `Enabled` to be true.

### Errors

Failures are D-Bus errors with these names. Each one is a promise about what Loft did.

| Error | Meaning | Promise |
|---|---|---|
| `chat.loft.Error.Disabled` | The user hasn't switched this on. | Nothing touched. |
| `chat.loft.Error.NoSuchAccount` | No account with that id. | Nothing touched. |
| `chat.loft.Error.NotSupported` | This kind can't do this (matches `can`). | Nothing touched. |
| `chat.loft.Error.NotSignedIn` | The service is at its sign-in page. | Nothing touched. |
| `chat.loft.Error.UnsafeText` | The text is empty, over 2,000 characters, or can't be made to arrive as one plain message. | Nothing typed. |
| `chat.loft.Error.NotFound` | No conversation with that key. | Nothing typed. |
| `chat.loft.Error.DraftInTheWay` | The message box already holds the user's own text. | Their text is untouched, nothing sent. |
| `chat.loft.Error.Timeout` | Ran out of time before anything was sent. | Nothing sent, nothing of Ari's left in the box. |
| `chat.loft.Error.Failed` | Anything else that went wrong before send was pressed. | Nothing sent, nothing of Ari's left in the box. |
| `chat.loft.Error.Unconfirmed` | `Send` only: send was pressed, and Loft could not see the message in the chat. | It may or may not have gone. Loft does not try again. |

Ari tells the user "sent" only when `Send` returns without an error, so `Send` must
never return cleanly on a guess.

## Find

`Find(account, query)` returns `(matches, complete)`. Each match is `(key, title, type)`.

1. **What is searched:** every conversation in the account's chat list, including rows
   the page hasn't rendered. Conversations the user has never opened a chat with are
   out of scope.
2. **What matches:** compare without regard to case or accents. A conversation matches
   when every word of `query` is the start of some word of its title. "gail" matches
   "Gail Borg"; "gail b" matches "Gail Borg"; "ail" matches nothing.
3. **Order:** titles equal to the whole query first, then the rest in chat-list order.
4. **Size:** at most 10 matches.
5. **`complete`** is true only when the list holds every matching conversation in the
   chat list. If the sweep was cut short, or more than 10 matched, it is false. Ari
   relies on this to know that "one Gail" really means one, so never report true on a
   partial sweep.
6. **`type`** is `"person"`, `"group"` or `"unknown"`. Where the key tells them apart
   (WhatsApp `@g.us`, Slack `C`/`G` ids), say so; otherwise `"unknown"`.
7. **No side effects:** `Find` must not open a conversation (that marks messages read),
   must not leave text in a search box, and must leave the user's view as it was,
   scroll position included.
8. **Windows:** nothing is shown, raised or focused. It works with Loft closed to the
   tray and wakes a service that isn't loaded.
9. **Time:** answer or fail with `Timeout` within 30 seconds, waking included.

## Send

`Send(account, key, text)` does these steps in order and stops at the first that fails.

1. Refuse what can be refused without touching the page (`Disabled`, `NoSuchAccount`,
   `NotSupported`, `NotSignedIn`, `UnsafeText`).
2. Open the conversation with that key. Not there: `NotFound`.
3. Check that the conversation now open is the one asked for, by its key, not its title.
4. If the message box already holds text, stop with `DraftInTheWay` and leave it alone.
5. Put `text` in the box as literal text, then read the box back. It must equal `text`.
   If it doesn't, clear what was typed and fail.
6. Check again that the open conversation is still the one asked for. Then press send,
   once.
7. Confirm the message shows in the conversation as the newest outgoing message, with
   that text. Only then return. Otherwise `Unconfirmed`.

Rules that hold throughout:

- **Plain text only.** The text must arrive as one ordinary message. It may contain
  newlines, emoji and any script. If the service would treat it as a command or open a
  picker that changes what is sent (a leading `/` in Slack or Telegram, for example),
  either make it arrive literally or refuse with `UnsafeText`. Step 5 is the backstop.
- **Use the service's send control** where there is one. Where only the Enter key
  works, make sure no mention or emoji picker is open first.
- **Never twice.** No retry once send has been pressed. Calls for one account run one
  at a time, in the order they arrived.
- **No windows.** Nothing is shown, raised or focused, and keyboard focus is never
  taken from the app the user is in (they may be typing in Ari). It works with Loft
  closed to the tray and with the service not yet loaded.
- **Put things back.** When it's done, return the service to the conversation that was
  open before, if there was one. This one is a strong preference, not a hard rule.
- **Time:** 30 seconds for the whole call. Running out before step 6 is `Timeout`;
  after it, `Unconfirmed`.

## Compose

`Compose(account, key, text)` is steps 1 to 5 of `Send`, then it shows and focuses the
service's window (as `Show()` does today) with the caret in the message box, so the
user only has to press send. It never presses send. With a draft in the way it still
shows the conversation, leaves the draft, and fails with `DraftInTheWay`.

Ari uses `Compose` when a kind can't `Send` yet, and when the user prefers to press
send themselves.

## Permission

Any program on the session bus could call this, so:

- A switch in the hub's global settings, **off by default**. Suggested label: "Let
  other apps send messages", with a line saying that assistants such as Ari use it.
  The wording is Keith's to approve.
- While it is off, `Find`, `Compose` and `Send` fail with `Disabled`. `Enabled` and
  `ListAccounts` still answer, so Ari can tell the user what to switch on.
- Working out which program is calling is not asked for: from inside the Flatpak
  sandbox it can't be done reliably. The switch is the whole of it.

## Starting Loft when it isn't running

Ari will ship as a Flatpak and can't launch another app from its sandbox, but it can
make a D-Bus call. So, if it can be made reliable: ship a D-Bus service file for
`chat.loft.Loft` that starts Loft minimised to the tray (`--minimized`), so the first
call from Ari starts it. Check it on GNOME and KDE at least: a bus-started app only
gets the display variables the session exported to the bus. If it can't be made
reliable, leave it out and say so; Ari will then tell the user to open Loft.

## Keep the page-side code reusable (a preference)

Ari may later load the same code in a web view of its own, for people who don't have
Loft. Where it costs nothing in reliability, keep finding, typing, sending and
confirming as page-side functions that take `(doc, win)` like today's adapters and
call nothing from Electron. Where a step does need Electron (trusted input events, for
example), note which step and why in the hand-back.

## Kinds, in the order Ari needs them

1. **WhatsApp**
2. **Messenger**
3. **Slack**
4. **Telegram**
5. **Element**
6. NextCloud Talk: Ari has no use for it yet. Include it only if it comes free.

A kind that can `find` and `compose` but not yet `send` is still worth shipping: `can`
tells Ari.

For Element, the room list carries no room ids (the adapter's own note). Element puts
its Matrix client on the page as `window.mxMatrixClientPeg` (seen in element-web's
`MatrixClientPeg.ts`, 27 December 2026), which may give room ids, names and a send
that handles encryption. Treat that as a lead to check, not a fact.

## What Ari promises

- It calls `Send` only after the user has confirmed the person and the text, unless
  they turned that question off in Ari.
- One `Send` per request. It never repeats a `Send` that ended in `Unconfirmed`.
- When `Find` isn't `complete`, or returns more than one match, Ari asks the user which
  one before anything is sent.
- Text is plain and at most 2,000 characters.

## Out of scope

Reading messages, replying to notifications, attachments, calls, creating groups, and
starting a chat with someone who isn't in the chat list.

## Testing

**Never send a test message to a real contact.** Ask Keith which conversation to use
before the first live `Send` or `Compose`, in every service.

Once it's built, these should work from a terminal (the key is an example):

```sh
busctl --user get-property chat.loft.Loft /chat/loft/Loft chat.loft.Messaging Enabled
busctl --user call chat.loft.Loft /chat/loft/Loft chat.loft.Messaging ListAccounts
busctl --user call chat.loft.Loft /chat/loft/Loft chat.loft.Messaging Find ss whatsapp "gail"
busctl --user call chat.loft.Loft /chat/loft/Loft chat.loft.Messaging Compose sss whatsapp "447700900123@c.us" "Running ten minutes late"
```

The matching rule and every refusal can be tested without a live site. The live pages
need Keith's eyes.

## What to hand back

A short document in the Loft repo (tell Keith its path) with:

1. The interface as built, wherever it differs from this one.
2. For each kind, what `can` holds, and what stopped anything missing.
3. Which steps needed Electron and couldn't be page-side.
4. Known limits: things that look sent but aren't, text that is refused, how long
   `Find` takes on a long chat list.
5. Whether Loft starts on a D-Bus call, and on which desktops that was checked.
6. The Loft version that ships it.
