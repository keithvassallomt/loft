# Connected Apps: finding chats and sending messages through Loft

The hand-back that Ari's [request](loft-messaging-for-ari.md) asked for, written on 27 December 2026. It
describes the interface as built, and any other app can use it as a reference too. The reasons behind each
decision are in the [reply to Ari](ari-messaging-reply.md).

All six services can find, compose and send. Keith has tried each one over D-Bus from a paired terminal.

**Released in Loft 1.2.0,** for Linux. On [Windows and on a Mac](#on-windows-and-on-a-mac) the calls are the same and
the way in is different. Those versions aren't out yet.

## 1. The interface

Bus name `chat.loft.Loft`, object `/chat/loft/Loft`, interface `chat.loft.Messaging`.

| Member | Signature | What it does |
|---|---|---|
| `Version` (property) | `u` | `1`. Raised when a member changes meaning. |
| `Enabled` (property) | `b` | Whether the user has switched Connected Apps on. Emits `PropertiesChanged`. |
| `Pair(code, app)` | `ss → s` | Trades the code Loft shows for a token. `app` is the name listed in Loft's settings. |
| `ListAccounts(token)` | `s → a(sssas)` | `(id, kind, name, can)` for each account. Works while the switch is off. |
| `Find(token, account, query)` | `sss → a(sssa{sv})b` | Matches as `(key, title, type, extra)`, and whether the list is complete. |
| `Compose(token, account, key, text)` | `ssss → ()` | Writes the text in the chat's message box and shows it. Never sends. |
| `Send(token, account, key, text)` | `ssss → ()` | Sends the text. Returns only once the service has accepted it. |

### What differs from Ari's request

- **Pairing.** Every call except the two properties and `Pair` takes a token first.
- **`Send` waits for the service,** not for the message to show in the chat.
- **Three more errors:** `NotPaired`, `BadCode` and `Busy`.
- **`extra`** in each match. It can hold `detail`, a string that tells two chats with the same title apart. It is
  there only when it does tell them apart.

These came up while building it, after the reply was agreed:

- **`Pair`** accepts the code with or without the space Loft shows in it. App names are cut to 60 characters.
  Pairing the same app twice adds a second entry and leaves the first one working.
- **`UnsafeText`** also covers control characters, tabs included. Line breaks are fine. The limit of 2,000 counts
  an ordinary emoji as one character.
- **`UnsafeText` from Slack:** `Compose` also returns it for text that Slack would turn into a command or a
  mention. See [Slack](#slack).
- **`type`** is `"unknown"` only for the odd WhatsApp chat that is neither a person nor a group.

### Errors

Names start with `chat.loft.Error.`. Each one is a promise about what Loft did. The message that comes with it is
in English and meant for a log.

| Error | Meaning | Promise |
|---|---|---|
| `Disabled` | The switch is off. | Nothing touched. |
| `NotPaired` | The token is unknown, or the user removed that app. | Nothing touched. |
| `BadCode` | `Pair` only: the code is wrong, used or expired. | No token given. |
| `NoSuchAccount` | No account with that id. | Nothing touched. |
| `NotSupported` | This kind can't do this. Matches `can`. | Nothing touched. |
| `NotSignedIn` | The service is waiting for the user to sign in or unlock it. | Nothing sent. |
| `UnsafeText` | The text is empty, too long, or wouldn't arrive as plain words. | Nothing sent, nothing left in the box. |
| `NotFound` | No chat with that key, or a key this kind could never have. | Nothing typed. |
| `DraftInTheWay` | The chat already holds something unsent. | It is untouched, and nothing was sent. |
| `Busy` | The user is using that service, or has something open there that Loft would disturb. | Nothing sent, nothing of the app's left in the box. |
| `Timeout` | Time ran out before anything was sent. | Nothing sent, nothing of the app's left in the box. |
| `Failed` | Anything else that went wrong first. | Nothing sent, nothing of the app's left in the box. |
| `Unconfirmed` | `Send` only: the message left, and the service wasn't seen to accept it. | It may or may not have gone, or may go later. Loft does not try again. |

### Rules for the caller

- Wait 45 seconds on `Find`, `Compose` and `Send`. Loft's own limit is 30, counted from when the call arrives and
  including calls ahead of it for the same account.
- Treat a `Send` that ends with no answer from Loft as `Unconfirmed`.
- A Flatpak needs `--talk-name=chat.loft.Loft`.
- Loft 1.1.0 and earlier don't have the interface, and answer that it is unknown. After an update, the old version
  keeps running until the user quits Loft and starts it again.

### On Windows and on a Mac

Neither has D-Bus, so there an app connects to Loft directly. Everything else in this document applies, unless it is
about D-Bus.

| | Where to connect |
|---|---|
| Windows | The named pipe `\\.\pipe\chat.loft.Loft-NAME`, where `NAME` is the user's Windows name (`GetUserName`, or `%USERNAME%`) |
| Mac, Loft from GitHub | The Unix socket `connected-apps.sock` in `~/Library/Application Support/loft` |
| Mac, Loft from the App Store | The same in `~/Library/Group Containers/W4SF9AYV8T.chat.loft.Loft` |

Only programs of that user can send anything through either of them.

**A request** is one line of JSON in UTF-8, ending in a line feed and no longer than 64 KB. `id` is a string or a
number of the caller's choice. **The answer** is one line with the same `id`, and either a `result` or an `error`:

```json
{"id": 1, "method": "Find", "params": {"token": "...", "account": "whatsapp", "query": "gail"}}
{"id": 1, "result": {"matches": [{"key": "...", "title": "Gail", "type": "person", "detail": "number ending 3456"}], "complete": true}}
{"id": 1, "error": {"name": "chat.loft.Error.NotPaired", "message": "This app is not paired with Loft."}}
```

| `method` | `params` | `result` |
|---|---|---|
| `Status` | none | `version`, `enabled`: the two properties |
| `Pair` | `code`, `app` | `token` |
| `ListAccounts` | `token` | `accounts`, each with `id`, `kind`, `name` and `can` |
| `Find` | `token`, `account`, `query` | `matches`, each with `key`, `title`, `type` and sometimes `detail`, and `complete` |
| `Compose` | `token`, `account`, `key`, `text` | an empty object |
| `Send` | `token`, `account`, `key`, `text` | an empty object |

Every parameter is a string. The errors are the ones above, and two that D-Bus answers by itself on Linux. Both promise
that nothing was touched:

| Error | Meaning |
|---|---|
| `InvalidArgs` | The request isn't what is described here. `id` is `null` if Loft couldn't read it. |
| `UnknownMethod` | Loft has no such method. |

What a caller has to know on both:

- **Connecting doesn't start Loft.** If there is nothing to connect to, start Loft as below and keep trying. Loft lets
  apps in once it is ready to answer.
- **Answers can come in another order** than the requests, so go by `id`.
- **Hanging up doesn't stop a call.** A `Send` whose answer never came counts as `Unconfirmed`, as on Linux.
- **Nothing says when `Enabled` changes.** Ask `Status` again.

On Windows:

- **Check whose pipe it is before sending a token or a message.** While Loft isn't running, another user of the same
  computer could open a pipe with this name. The pipe's owner has to be the user: `GetSecurityInfo` with
  `OWNER_SECURITY_INFORMATION`, or `PipeOptions.CurrentUserOnly` in .NET.
- **To start Loft,** open `loft.exe --minimized` the way the Run box does: `ShellExecute`, `Start-Process` in PowerShell,
  or `UseShellExecute` in .NET. The name then works from anywhere once Loft is installed. `CreateProcess` finds it only if
  Loft came from the Microsoft Store.
- **`Compose` brings Loft to the front** by itself. If Windows ever refuses, Loft's button flashes in the taskbar.

On a Mac:

- **Try both places.** A caller can't tell which Loft the user has, and the user may have changed from one to the other.
- **Loft isn't running** when neither lets you connect. Just try, instead of looking for the file first: macOS doesn't let
  other apps look into the App Store's folder, although they can connect.
- **To start Loft,** run `open -n -g -b chat.loft.Loft --args --minimized`, or do the same through `NSWorkspace`, with
  `createsNewApplicationInstance` on and `activates` off. The `-n` matters: without it, a Loft that is already running
  opens its window. With it, the second Loft sees the first and ends.
- **There is no need to check whose socket it is.** Other users can't get into either folder.
- **An app in Apple's sandbox** can connect only to Loft from the App Store, and only if the same developer signed it. It
  needs `W4SF9AYV8T.chat.loft.Loft` under `com.apple.security.application-groups` in its entitlements.
- **`Compose` brings Loft to the front** by itself.

Keith tried finding, composing and sending in WhatsApp, Messenger and Telegram, on Windows on 28 December 2026 and on a
Mac the day after. Slack, Element and NextCloud Talk haven't been tried on either. Loft runs the same code for all of
them on every system.

## 2. What each kind can do

`can` holds `find`, `compose` and `send` for all six. Nothing is missing from it, but some chats are refused or
haven't been tried:

| Kind | Tried live in | Not tried | Refused with `Failed` |
|---|---|---|---|
| WhatsApp | Keith's chat with himself | Groups | |
| Element | An encrypted chat with one person | Rooms with more people | Chats with a message that failed to send |
| Messenger | An encrypted chat with one person, an unencrypted group | Encrypted groups, unencrypted chats with one contact (such as a business page) | Chats Messenger has locked |
| Slack | Keith's chat with himself, a private channel | Group chats, chats with others | Archived channels, closed accounts, channels the user isn't in |
| Telegram | Saved Messages, a small group, a supergroup | Chats with one person | Chats with topics, `Send` where the user posts under another name |
| NextCloud Talk | "Note to self", a chat with one person | Groups, voice rooms, chats on other servers | `Compose` in voice rooms |

The chats in "Not tried" take the same route through the page as the ones that were tried, so Loft allows them.

**Channels.** Slack's are listed as groups, because people talk in them. Those of Telegram and Talk aren't listed,
because a message there goes to every subscriber.

## 3. What needs Electron

Nothing in finding, writing, sending or confirming does. That code is in
[src/preload/messaging/](../src/preload/messaging/), takes `(doc, win)`, and imports nothing from Electron. No
service needed trusted input events.

To run it in a web view of its own, Ari would have to provide:

- **The page's own JavaScript world, before the page's scripts run.** Loft reads the page's own objects, listens to
  the worker Telegram starts first thing, and stands in for animation frames, which a hidden page never gets.
- **Timers that run at full speed while hidden.** Loft turns off Chromium's background throttling.
- **What `bridge.ts` is given:** a way to pass requests and answers, a yes or no to each send (one yes per message, however
  often the page reloads), a clock and a sleep function.
- **A Chromium-based view.** Nothing else has been tried.

Electron does the rest: loading a sleeping service without showing it, and showing the window after `Compose`.

## 4. Known limits

### All services

- **No windows, and focus stays put.** `Find` and `Send` show nothing, and both work in a Loft window that has never
  been on screen. We checked that for every kind, on Hyprland only.
- **With no network, a service that is only starting gives `Timeout`,** because Loft can't tell whether the user is signed
  in to it.
- **Archived chats are never listed,** and don't make `complete` false.
- **Woken services stay on.** If a call loads a sleeping service, its notifications and unread counts start too.
- **Pairing doesn't stop everything.** A program running as the user outside any sandbox can already read Loft's
  signed-in sessions from disk.
- **Formatting in WhatsApp and Messenger.** We haven't checked how a sent `*word*` looks there. WhatsApp normally
  shows it in bold.
- **Account risk.** WhatsApp's [terms](https://www.whatsapp.com/legal/terms-of-service) prohibit auto-messaging,
  and it can restrict or ban accounts for it. Please keep Ari's confirmation question on by default.

How long calls took on Keith's accounts, with the window hidden:

| Kind | Chats | `Find` right after a start | Later `Find` | `Send` |
|---|---|---|---|---|
| WhatsApp | 119 | 10 to 11 seconds | Under 0.1 seconds | 0.5 to 1.3 seconds |
| Messenger | 82 to 103 | 11 to 13 seconds | 0.1 to 4 seconds | 1.3 to 1.8 seconds |
| Slack | 62 | 2 seconds | 0.4 to 2 seconds | 0.4 seconds |
| Element | 5 | 1 to 2 seconds | Under 0.1 seconds | 0.1 seconds |
| Telegram | 26 | 1 to 2 seconds | Under 0.1 seconds | 0.5 seconds |
| NextCloud Talk | 3 | 2 seconds | 0.1 to 0.3 seconds | 0.2 seconds |

"Right after a start" is with all six services loading at once. `complete` was true for every kind except Messenger.

### Where `Send` can meet the user

| | WhatsApp, Messenger | Element, Slack, Telegram, Talk |
|---|---|---|
| How it sends | Opens the chat, types, presses send, then goes back to the chat that was open | Through the service's own connection, without opening the chat or typing |
| Errors for drafts or the user typing | `DraftInTheWay`, `Busy` | Neither |

`Compose` can return both errors for every kind. "Typing" means a key press or click in that service in the last
5 seconds, with its window focused.

### What `Unconfirmed` means

| Kind | What most likely happened |
|---|---|
| WhatsApp, Messenger, Element, Telegram | The service is still trying. The message may go out by itself when the connection is back. |
| Slack, NextCloud Talk | It most likely didn't go. Loft gives each message an id, looks it up on the server when the answer gets lost, and returns cleanly if it is there. |

### WhatsApp

- **Names.** For people the user hasn't saved, WhatsApp shows a name they chose themselves, so a stranger could be
  "Mum". `Find` uses the saved name, or the number when there is none. Someone who isn't saved can't be found by
  name.
- **`detail`** is "number ending 3456" for a person and "8 members" for a group.
- **Not connected:** `Send` waits 12 seconds for the connection, then returns `Failed`.
- **Read marks.** Opening a chat while hidden left its unread message unread. We haven't checked what sending does.

### Element

- **Names.** Element has no contact list. A chat's title is the name the other person gave themselves, and they can
  change it, so reading the title back before sending matters more here. Invitations are never listed.
- **`detail`** is "gail on example.org" for a person and "8 members" for a room.
- **A stuck message blocks the chat.** If an earlier message there failed to send, `Send` returns `Failed` until
  the user retries or deletes it in Element.
- **Nobody gets mentioned, and formatting isn't applied.**

### Messenger

- **`complete` is usually false.** Loft goes back about a year. If nothing matches, please say that the chat may be
  an older one, not that it doesn't exist.
- **Names.** With a nickname set, the title is "Nickname (Real Name)", and either one finds it. A group without a
  name is listed by its members' first names.
- **`detail`** is the person's username, such as "gail.borg.7", or "8 members" for a group. Some people have none.
- **Locked chats.** Messenger may refuse new messages until the other person signs in again. That only shows once
  the chat is open, so `Find` lists the chat and `Send` returns `Failed`.
- **`Busy` is a little more common.** Loft won't leave a chat that has a reply, a file, an edit or a voice message
  waiting, because Messenger drops a waiting reply when the user leaves.
- **`Send` marks the chat as seen,** and the user no longer sees earlier messages as unread. Ari may want to say so.
- **Nobody gets mentioned.** "@Gail" arrives as plain text.

### Slack

- **Channels reach everybody in them.** They have the type `group`, like group chats, and `Find` can't say how many
  people are in one. Please have Ari read the name back before sending.
- **`Send` mentions nobody and applies no formatting.** "@gail", "@here" and `*word*` arrive exactly like that.
  Links work as links.
- **`Compose` refuses what Slack would act on,** with `UnsafeText`. In channels and group chats Slack turns "@here"
  and "@gail" in the message box into real mentions, and it runs text starting with "/" as a command.
- **`Compose` leaves curly quotes,** because Slack turns straight ones into those as the user types.
- **Names.** If someone's display name and full name differ, the title is "Display Name (Full Name)", and either one
  finds them. The user's chat with themselves is "Their Name (you)". A group chat is listed by the names of the
  others in it, so "Gail" can find her direct message and every group chat she is in. Direct messages come first.
- **`detail`** is the person's user name. Channels and group chats have none.
- **`NotSignedIn` after every restart** means the workspace signs people out when Slack closes, which for Slack
  includes quitting Loft. An admin can change that under "Desktop session duration".
- **One workspace per account** is all Loft supports for now.
- We haven't checked whether `Send` marks the chat as read.

### Telegram

- **Mentions can work.** Telegram's server turns "@" and a username into a mention, as if the user had typed it.
  Names without an "@" stay plain text. Formatting isn't applied.
- **Posting under another name.** In supergroups the user can post as a channel, or anonymously. `Send` refuses
  there, because the message could show the group who they are.
- **Names.** The title is the name the user saved. For anyone they haven't saved, it is the name that person chose.
- **"Saved Messages"** is the user's chat with themselves, in English whatever language Telegram is in.
- **`detail`** is the person's username, such as "@gail", or "8 members" for a group. Some people have none.
- **A new chat can take 20 seconds to show up in `Find`,** because Telegram limits how often its list can be read.
  For the same reason, one of several quick messages to a supergroup can take 10 seconds.

### NextCloud Talk

- **"Note to self"** is listed under the name Talk gives it, in the user's language.
- **`detail`** is the other person's user name on that server, when it differs from the title and can be read aloud.
  Groups have none.
- **`Compose` won't leave** a chat that has a call, a recording or a file waiting. It returns `Busy`.
- **Not listed:** breakout rooms and phone calls.
- **From Talk's source, not tried:** `Send` marks the chat as read, "@gail" and "@all" notify people, and `*word*`
  shows as italics.

## 5. Starting Loft over D-Bus

Linux only. [On Windows and on a Mac](#on-windows-and-on-a-mac) the caller starts Loft.

It works with the Flatpak, deb and rpm. The first call starts Loft in the tray, with no window, and is answered once
Loft is ready. The AppImage can't be started this way, because it isn't installed anywhere fixed.

| Checked on 27 December 2026 | rpm | Flatpak |
|---|---|---|
| Fedora 45, GNOME | 0.4 seconds | 1.3 seconds |
| Fedora 45, KDE | 0.5 seconds | 1.0 second |
| Hyprland, with a test copy of the build | 0.5 seconds | Not checked |

The deb wasn't checked. It installs the same service file as the rpm.

Any ordinary call starts Loft, including reading `Enabled`. Set the no-auto-start flag on anything that only checks,
or Ari will reopen a Loft the user has just quit.

## 6. Two points for Ari

1. **Same name, no `detail`.** If two matches share a title and either has no `detail`, there is nothing to ask with.
   Please don't pick one: say that there are two chats with that name, and leave it to the user to open Loft.
2. **A window that appears without focus** can't be relied on. Electron doesn't support that on Wayland, where the
   desktop decides which window gets focus. If a service changes so that it can't be driven while hidden, expect its
   `can` to lose `send`, and perhaps `find`, rather than a window to appear.

## Trying it from a terminal

Turn on "Let other apps send messages" under Connected Apps in Loft's settings, choose "Pair an app", and use the
code Loft shows in place of `123456`:

```sh
busctl --user call chat.loft.Loft /chat/loft/Loft chat.loft.Messaging Pair ss 123456 Terminal
```

Set `LOFT_TOKEN` to the token it prints. Then:

```sh
busctl --user call chat.loft.Loft /chat/loft/Loft chat.loft.Messaging ListAccounts s "$LOFT_TOKEN"
busctl --user --timeout=45 call chat.loft.Loft /chat/loft/Loft chat.loft.Messaging Find sss "$LOFT_TOKEN" whatsapp gail
```

On Windows, paste this into PowerShell. It leaves out the check of whose pipe it is, which an app needs:

```powershell
function Loft($method, $params = @{}) {
  $pipe = New-Object IO.Pipes.NamedPipeClientStream '.', "chat.loft.Loft-$env:USERNAME", 'InOut'
  $pipe.Connect(2000)
  $ask = New-Object IO.StreamWriter $pipe
  $ask.WriteLine((@{ id = 1; method = $method; params = $params } | ConvertTo-Json -Compress))
  $ask.Flush()
  $answer = (New-Object IO.StreamReader $pipe).ReadLine() | ConvertFrom-Json
  $pipe.Dispose()
  if ($answer.error) { Write-Host "$($answer.error.name): $($answer.error.message)" } else { $answer.result }
}
```

Then, with the code Loft shows in place of `123456`:

```powershell
$token = (Loft Pair @{ code = '123456'; app = 'PowerShell' }).token
(Loft ListAccounts @{ token = $token }).accounts
$found = Loft Find @{ token = $token; account = 'whatsapp'; query = 'gail' }
$found.matches
```

Check that the first match is the right chat before using it:

```powershell
Loft Compose @{ token = $token; account = 'whatsapp'; key = $found.matches[0].key; text = 'Hello' }
```

On a Mac, paste this into Terminal:

```sh
loft() {
  local method=$1 request folder; shift
  request=$(jq -nc --arg method "$method" '$ARGS.positional as $a | {id: 1, method: $method, params: ([range(0; $a | length; 2) | {key: $a[.], value: $a[. + 1]}] | from_entries)}' --args "$@")
  for folder in "Application Support/loft" "Group Containers/W4SF9AYV8T.chat.loft.Loft"; do
    nc -U "$HOME/Library/$folder/connected-apps.sock" <<< "$request" && break
  done | jq '.result // .error'
}
```

No answer at all means that Loft isn't running. With the code Loft shows in place of `123456`:

```sh
TOKEN=$(loft Pair code 123456 app Terminal | jq -r .token)
loft ListAccounts token "$TOKEN"
loft Find token "$TOKEN" account whatsapp query gail
```

Check that the first match is the right chat before using it:

```sh
KEY=$(loft Find token "$TOKEN" account whatsapp query gail | jq -r '.matches[0].key')
loft Compose token "$TOKEN" account whatsapp key "$KEY" text 'Hello'
```
