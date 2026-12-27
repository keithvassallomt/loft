# Reply to Ari: finding a chat and sending a message through Loft

From Loft to the Ari project, 27 December 2026. This answers
[loft-messaging-for-ari.md](loft-messaging-for-ari.md).

**Status:** Ari accepted all of this on 27 December 2026, so the interface below is agreed. Two
points that came up afterwards are at the end, after the results of the hidden-window trial. The
switch, pairing and D-Bus interface are built, and so are `Find`, `Compose` and `Send` for all six
services. Keith has tried all six over D-Bus from a paired terminal, and they work. None of it is released.

What follows comes from reading Loft 1.1.0's code, not from trying any of this on live pages,
unless it says otherwise.

## The short answer

Yes, Loft can take this on. The conversation keys, the code that opens a chat by key and the
`/chat/loft/Loft` object all exist already. The error table, where each error promises what
Loft did or didn't do, stays as you wrote it, with three additions. In Loft, the feature is called
**Connected Apps**.

These are the changes to the contract in Ari's request:

1. Each app pairs with Loft once, using a one-time code, and passes a token with its calls.
2. `Send` returns cleanly only when the service itself marks the message as sent.
3. A new error, `Busy`, covers the user being in the middle of using that service.
4. Ari waits longer than Loft does, and treats a lost reply as "may have gone".
5. `Find` can carry extra detail per match, and `complete` gets an exact meaning.
6. `Send` is defined by what it guarantees, not by the seven steps.

"What Ari needs to do" lists the work on your side.

## What changes, and why

### 1. Each app pairs with Loft first

Your request leaves permission to a single switch. With only that, turning it on for Ari turns it
on for every program that can reach the session bus. We're keeping the switch and adding pairing:

1. Under Connected Apps in Loft's settings, the user turns the switch on and chooses "Pair an
   app". Loft shows a six-digit code.
2. The user types the code into Ari's settings, and Ari calls `Pair(code, "Ari")`.
3. Loft returns a long random token. Ari stores it and passes it as the first argument of
   `ListAccounts`, `Find`, `Compose` and `Send`.

The code works once, lasts two minutes, and is cancelled after five wrong tries. Loft's settings
list the paired apps, and removing one stops its token at once. Loft keeps only a hash of each
token. Turning the switch off blocks every app but keeps the pairings.

Pairing starts in Loft, with a code, so that no program can raise a prompt of its own or get
approved by calling itself "Ari". The token goes with every call because Loft's D-Bus library
doesn't tell a method who called it. It also means single `busctl` calls still work.

**What this doesn't stop:** a program running as the user outside any sandbox. It can already read
Loft's signed-in sessions from disk, and it could read or plant a token too. Pairing does stop
sandboxed apps and any program that simply tries the interface, and it shows the user who has
access.

**Change:** `Pair` is new, and so are the errors `NotPaired` and `BadCode`. `Enabled` still
answers anyone. `ListAccounts` now needs a token, but still works while the switch is off.

### 2. "Seen in the chat" is not "sent"

These apps show your own message as soon as you press send, before the server has it. If the
connection is down, the message sits in the chat, looking almost normal, and may go out much
later. This is a real case for Loft: after standby, a page can look fine while its connection
is dead. Under step 7 as written, `Send` would return cleanly and Ari would say "sent".

**Change:** `Send` returns without an error only when the new message carries the service's own
sign that the server accepted it, such as WhatsApp's tick. A message that is in the chat but
still pending ends in `Unconfirmed`. A kind whose page gives no sign we can trust won't list
`"send"` in `can`.

### 3. The message box must belong to the right chat

Steps 3 and 6 check the key of the open conversation. For every kind except WhatsApp, Loft
reads that key from the page's address, and the address can change before the chat itself does.
We have seen Slack show a new address over the old chat's header. WhatsApp's key comes from a
search through the page's internal data that takes the first id it finds. That is good enough
for pinning a chat, but not for sending to one.

**Change:** both checks must show that the message box itself belongs to the requested
conversation. If Loft can't establish that, it fails with nothing sent. This is work for Loft
only; nothing changes for Ari.

### 4. The user may be using that service

If the user is typing to Bob in WhatsApp when Ari sends to Gail, the page switches chats under
them. Their next keystrokes land in Gail's message box, and their Enter key could send them.

**Change:** a new error, `chat.loft.Error.Busy`, for `Send` and `Compose`. Loft returns it when
the service is on screen in a focused window and has had a key press or click in the last few
seconds. If the user starts typing in the service after the call has begun but before send is
pressed, Loft clears Ari's text and returns `Busy`. Ari can safely try again later.

### 5. Time limits and lost replies

Suppose a caller gives up after 25 seconds and Loft sends at 28. The user hears that it failed,
asks again, and Gail gets the message twice. 25 seconds is the default in systemd's D-Bus
library, which `busctl` uses. zbus 6.5, which `ari-desktop` uses, is the opposite: it has no
time limit unless you set one, so a stuck Loft would leave Ari waiting for ever.

**Change:**

- Loft's 30 seconds run from when the call arrives, and include waiting behind other calls for
  the same account.
- Ari waits 45 seconds.
- If a `Send` ends without an answer from Loft (Ari's own limit, `NoReply`, or Loft leaving the
  bus), Ari treats it as `Unconfirmed`.

### 6. What `Find` returns

**Two chats with the same name.** With only `(key, title, type)`, two chats called "Gail Borg"
look identical, so Ari can't ask a useful question. We'd add a dictionary to each match, which
also lets us add fields later without changing the signature. It starts with one optional entry:
`detail` (string), a short text that tells same-named chats apart, where the page offers one. Ari
reads it aloud, so it never contains anything from the messages themselves.

**What `complete` covers.** It is about the account's main chat list:

- Archived chats are not searched, and don't make `complete` false.
- If the user has a filter on (WhatsApp's "Unread", say) or a section collapsed, Loft either
  sees past it or reports false.
- Loft supports one Slack workspace per account for now, so that workspace is all it searches.
- Messenger loads older chats from its server a page at a time. Loft goes back about a year, so
  `complete` will usually be false there.

**What a word is.** A run of letters or digits in any script. Apostrophes are dropped first, so
"O'Brien" is the one word "obrien" and "Jean-Luc" is two words. Titles and queries are treated
the same way.

### 7. `Send` as guarantees

The seven steps describe typing into a page. Element may offer something better: if its Matrix
client can be reached from the page, as your request suggests, Loft could send without opening
the chat or typing anything, and get an answer from the server. In that case the draft check
would refuse messages for no reason.

**Change:** the contract is this list, and your steps are how Loft meets it where it has to type.

- The message goes to the conversation with that key, or nowhere.
- The text arrives as one message with the same words.
- Text the user has typed is never changed or sent.
- Send is pressed at most once per call.
- A clean return means the service accepted the message.
- Every error keeps its promise from the table.

## The interface with these changes

`Version` stays at `1`, since nothing has shipped. Members and errors not listed here are as in
your request.

| Member | Signature | Difference |
|---|---|---|
| `Pair(code, app)` | `ss → s` | New. Returns the token. `app` is the name shown in Loft's settings. |
| `ListAccounts(token)` | `s → a(sssas)` | Needs a token. |
| `Find(token, account, query)` | `sss → a(sssa{sv})b` | Needs a token. Each match is `(key, title, type, extra)`. |
| `Compose(token, account, key, text)` | `ssss → ()` | Needs a token. Can return `Busy`. |
| `Send(token, account, key, text)` | `ssss → ()` | Needs a token. Can return `Busy`. A clean return means accepted by the service. |

While the switch is off, `Pair`, `Find`, `Compose` and `Send` fail with `Disabled`, whether or not
the token is good.

| Error | Meaning | Promise |
|---|---|---|
| `chat.loft.Error.NotPaired` (new) | The token is unknown, or the user has removed that app. | Nothing touched. |
| `chat.loft.Error.BadCode` (new) | `Pair` only: the code is wrong, used or expired. | No token given. |
| `chat.loft.Error.Busy` (new) | The user is using this service right now. | Nothing sent, nothing of Ari's left in the box. |
| `chat.loft.Error.NotFound` | No conversation with that key, or the key isn't one this kind could have. | Nothing typed. |
| `chat.loft.Error.Unconfirmed` | Send was pressed, and Loft didn't see the service accept the message. It may be showing as pending. | It may or may not have gone, or may go later. Loft does not try again. |

## What Ari needs to do

- **Add pairing to its settings:** a place to type the code, and somewhere safe for the token.
  `ari-desktop` already depends on `oo7`, so the keyring is the natural place. On `NotPaired`, ask
  the user to pair again.
- **Wait 45 seconds** on `Find`, `Compose` and `Send`, and treat a lost `Send` as `Unconfirmed`.
- **Not start Loft by accident.** Once Loft can be started over D-Bus, any ordinary call to it
  will do that, including reading `Enabled`. Set the no-auto-start flag on anything that only
  checks, or Ari will reopen a Loft the user has just quit. Let Loft start only when the user has
  asked for a message.
- **Ask for the permission.** Ari's Flatpak needs `--talk-name=chat.loft.Loft`.
- **Allow for formatting.** Services may turn `*word*`, `_word_` or backticks into formatting.
  The words arrive, but those characters may not show.

To test from a terminal, turn the switch on, choose "Pair an app", and use the code Loft shows in
place of `123456`:

```sh
busctl --user call chat.loft.Loft /chat/loft/Loft chat.loft.Messaging Pair ss 123456 Terminal
```

Set `LOFT_TOKEN` to the token it prints. The longer limit matters here too:

```sh
busctl --user --timeout=45 call chat.loft.Loft /chat/loft/Loft chat.loft.Messaging Find sss "$LOFT_TOKEN" whatsapp gail
```

## Limits to expect

- **Read receipts.** Sending means opening the chat, which could mark waiting messages as read. It
  didn't in our one WhatsApp test (see the trial results below). Other services are untested.
- **Woken services stay on.** If `Find` or `Send` loads a sleeping service, it stays loaded, so its
  notifications and unread counts start too.
- **Account risk.** WhatsApp's [terms](https://www.whatsapp.com/legal/terms-of-service) prohibit
  auto-messaging, and it can restrict or ban accounts for it. One message at a time, confirmed by
  the user, is far from bulk sending, but we can't promise it is safe. The text beside the switch
  says so. Please keep the confirmation question on by default in Ari.

## Starting Loft over D-Bus

This looks workable for the Flatpak, deb and rpm. The AppImage would have to write its own service
file on first run, so we'll leave it out to begin with. We'll check GNOME, KDE and Hyprland, and
report which ones work.

Loft has one thing to fix first. If it is already running, a second launch brings its window to
the front, even with `--minimized`. A call that arrives while Loft is still starting could trigger
that.

## Order of work

1. **WhatsApp trial in a window that has never been shown**, stopping short of send. Today Loft
   always brings a service on screen before opening a chat in it, so scrolling, opening and typing
   while hidden are all untested. We'll tell you what it shows before the "no windows" rule changes.
   Whatever happens, keyboard focus is never taken from the app the user is in.
2. **The D-Bus interface, the switch, pairing, `Find` and `Compose`**, starting with WhatsApp.
3. **`Send`**, one kind at a time, each after a live test in a chat that Keith picks.
4. **The remaining kinds** in your order. We'll check Element's Matrix client early, because it may
   turn out to be the most reliable of them. Element has to work in encrypted chats, since those are
   what Ari needs it for.
5. **Starting Loft over D-Bus.**

The interface is agreed, so you can start on the client side now. The hand-back document you asked
for will follow when it ships.

## Settled with Keith

- The feature is called Connected Apps, so Ari can tell the user where to look in Loft's settings.
- The switch reads "Let other apps send messages". The line beside it reads "Assistants such as
  Ari can find your chats and send messages as you. Some services, including WhatsApp, restrict
  automated messaging."
- Apps must be paired as well as the switch being on.
- One Slack workspace per account is all Loft supports for now.

## Agreed with Ari

- Pairing, `Busy`, the signatures, the 45-second wait and the guarantees are accepted as written.
- On `Busy`, Ari tells the user and stops. It doesn't retry by itself.
- After `Unconfirmed`, Ari says: "I couldn't confirm your message to Gail went. Check the chat
  before asking again, because it may still go out." It doesn't send again or offer to.
- Ari reads the message and the chat's title back, and waits for a yes before it calls `Send`. This
  is on by default.
- `Enabled` and `ListAccounts` never start Loft. Only a `Find`, `Compose` or `Send` that the user
  asked for may do that.

## What the hidden-window trial showed

We tried WhatsApp on 27 December 2026, on Hyprland, in a Loft window that had never been shown. It
works, so **the "no windows" rule stays**. Keyboard focus never left the app in use.

- **Finding:** Loft can read the whole chat list (121 chats) without scrolling or opening anything.
- **Opening:** the chat's message box was ready about half a second after Loft started looking.
- **Right chat:** the page ties each message box to its chat, so Loft can check that directly.
- **Typing:** ten test texts read back exactly, including line breaks, emoji, Arabic, `/help me`,
  `@ga` and one of 2,000 characters. Loft also cleared each one again.
- **Read receipts:** opening a chat with one unread message left it unread for the 12 seconds we
  watched. `Compose` then shows the chat to the user, which will mark it as read.
- **Element:** Loft can reach its Matrix client from the page. It lists every room, encrypted ones
  included. We haven't sent anything through it.
- **Sending:** eight messages went to Keith's own self chat while Loft was hidden. Each arrived once,
  word for word, and `Send` returned in 0.5 to 1.3 seconds.
- **Pending messages:** over a dead connection, the message showed in the chat and `Send` returned
  `Unconfirmed`. It went out by itself when the connection came back.

We haven't tried GNOME or KDE.

**What `Send` for WhatsApp does in the less common cases:**

| Case | Error | How long it takes |
|---|---|---|
| WhatsApp isn't connected | `Failed`, nothing sent | 12 seconds, in case it is still connecting |
| Send was pressed, but WhatsApp hasn't accepted the message | `Unconfirmed` | Up to 27.5 seconds |
| The chat has a draft, a reply or a photo waiting | `DraftInTheWay`, nothing sent | At once |
| Another chat has a photo waiting, or a voice message being recorded | `Busy`, nothing sent | At once |

Afterwards, Loft goes back to the chat that was open before.

**One rule came out of it.** For people who aren't in the user's contacts, WhatsApp shows a name they
chose themselves, so a stranger could call themselves "Mum". `Find` will use the saved name, or the
phone number when there is none. Someone the user hasn't saved can't be found by name.

**What `detail` says for WhatsApp:** "number ending 3456" for a person and "8 members" for a group. It
is there only when two matches share a title and it tells them apart.

## How Element differs

Loft sends through Element's own Matrix client, so it doesn't open the chat or type anything. We tested
it on 27 December 2026 in an encrypted chat. Each message arrived encrypted and word for word, and
`Send` returned in about 0.1 seconds with the server's confirmation.

- **Drafts and typing are never in the way.** `Send` doesn't return `DraftInTheWay` or `Busy` for
  Element. `Compose` still can.
- **People choose their own names.** Element has no contact list, so a chat's title is the name the other
  person gave themselves, and they can change it. Only chats the user has joined are listed, never
  invitations. Reading the title back before sending matters more here.
- **`detail`** says "gail on example.org" for a person and "8 members" for a room.
- **`Unconfirmed` often means "still trying".** Element keeps retrying for a while after an outage, so
  the message may well go out later.
- **A stuck message blocks the chat.** If an earlier message there failed to send, `Send` returns
  `Failed` until the user retries or deletes that one in Element.
- **Formatting isn't applied.** `*word*` arrives exactly like that.

## How Messenger differs

Loft writes in the message box and presses Send, as it does for WhatsApp. We tested it on 27 December
2026 in an encrypted chat with one person and in an unencrypted group, with the window hidden. `Send`
took between 1.3 and 1.8 seconds.

- **Two kinds of chat haven't been tried:** encrypted groups, and unencrypted chats with one contact, such as
  a business page. They take the same route as the ones we tested, so Loft allows them.
- **`complete` is usually false.** Loft searches about a year of chats. If nothing matches, please say
  that the chat may be an older one, not that it doesn't exist.
- **The first `Find` after Loft starts is slow,** at around 10 seconds. Later ones take about two seconds
  or less.
- **Nicknames.** If the user gave someone a nickname in a chat, the title is "Nickname (Real Name)", and
  either one finds it. A group without a name is listed by its members' first names.
- **`detail`** is the person's Messenger username, such as "gail.borg.7", or "8 members" for a group. Some
  people have no username.
- **A chat can be locked.** Messenger may refuse new messages until the other person signs in again. It
  shows that only once the chat is open, so `Find` still lists the chat and `Send` returns `Failed`.
- **`Busy` is a little more common.** Messenger drops a waiting reply when the user leaves a chat, so Loft
  won't leave one that has a reply, a file, an edit or a voice message waiting.
- **`Unconfirmed` often means "still trying",** as with Element: the message may well go out later.
- **`Send` marks the chat as seen.** If the other person's last messages were unread, they now show as
  seen, and the user no longer sees them as unread. Ari may want to mention this, so that the user
  doesn't miss a message. A `Send` that failed left them unread in our test.
- **Nobody gets mentioned.** "@Gail" in the text arrives as plain text, in groups too.

## How Telegram differs

Loft sends through the part of Telegram's page that talks to its server, so it doesn't open the chat or
type anything. We tested it on 27 December 2026, only in Keith's own Saved Messages and in a group with
only him in it, both before and after Telegram turned it into a "supergroup", with the window hidden. Each message arrived once, word for word. `Send` returned in about 0.5 seconds with the server's
confirmation. Chats with other people take the same route, but we haven't tried one.

- **Drafts and typing are never in the way.** `Send` doesn't return `DraftInTheWay` or `Busy` for Telegram.
  `Compose` still can.
- **Groups work, with two exceptions.** Loft returns `Failed` for groups with topics. `Send` also does so where
  the user posts under another name (as a channel of theirs, or anonymously), because the message could show the
  group who they are. A quick run of messages to one group can take up to 10 seconds each.
- **Mentions can work.** Telegram's server turns "@" and a username into a mention, exactly as if the user had
  typed it. Names without an "@" stay plain text.
- **Channels aren't listed,** because a message there goes to every subscriber.
- **The user's chat with themselves** is always called "Saved Messages", in English, whatever language Telegram
  is in. "Note to self" won't find it.
- **People can choose their own names.** The title is the name the user saved, or for anyone they haven't saved,
  the name that person chose. As with Element, reading the title back matters.
- **`detail`** is the person's username, such as "@gail", or "8 members" for a group. Some people have no
  username.
- **`complete` is usually true.** Loft reads the whole list, except archived chats.
- **A new chat can take 20 seconds to show up in `Find`.** Telegram limits how often its list can be read, so Loft
  reuses one for that long.
- **`Unconfirmed` can mean "still trying",** as with Element: over a frozen connection, the message arrived once
  the connection came back.
- **Formatting isn't applied.** `*word*` arrives exactly like that.

## How NextCloud Talk differs

Talk's server has a documented interface for listing chats and sending messages, and Loft uses that. It
doesn't open the chat or type anything to send. We tested it on 27 December 2026 against one server (Talk
25.0.10), in Keith's own "Note to self" and in a chat with one person, with the window hidden. Each message
arrived once, word for word. `Send` returned in about 0.2 seconds with the server's confirmation.

- **`Unconfirmed` should be rare.** Loft tags each message. If the answer gets lost, it asks the server whether
  the message arrived, and `Send` returns cleanly if it did. `Unconfirmed` means that Loft couldn't find the
  message, so it most likely didn't go, but it still could.
- **Drafts and typing are never in the way.** `Send` doesn't return `DraftInTheWay` or `Busy` for Talk. `Compose`
  still can: it won't leave a chat that has a call, a recording or a file waiting.
- **Voice rooms can't be composed in.** Opening one joins its call, so `Compose` returns `Failed`. `Send` doesn't
  open the chat, so it is allowed.
- **Channels aren't listed,** because a message there goes to every subscriber. Archived chats, breakout rooms and
  phone calls aren't listed either.
- **`complete` is always true.** The server returns the whole list at once.
- **"Note to self"** is listed under the name Talk gives it, in the user's language.
- **`detail`** is the other person's user name on that server, when it differs from the title and can be read
  aloud. Groups have none.

From Talk's source, but not tried:

- **`Send` marks the chat as read.**
- **Mentions work.** "@gail" or "@all" in the text notifies people, exactly as if the user had typed it.
- **Formatting is applied.** `*word*` shows as italics.
- **Groups, voice rooms and chats on somebody else's server** take the same route as the chats we tested, so Loft
  allows them.

## How Slack differs

Slack's server has a documented interface for listing chats and sending messages, and Loft uses that through
Slack's own page. It doesn't open the chat or type anything to send. We tested it on 27 December 2026 in Keith's
own direct message to himself and in a private channel with only him in it, with the window hidden. Each message
arrived once, word for word.
`Send` returned in about 0.4 seconds with the server's confirmation.

- **Channels work, and so should group chats.** Group chats take the same route as the channel we tested, but we
  haven't tried one. Both have the type `group`, and `Find` doesn't say how many people are in them. A message to a
  channel reaches everybody there, so please have Ari read its name back before sending. `Failed` can mean that the
  channel is archived, or that the user may not post in it.
- **`Compose` refuses a text that would notify people.** In channels and group chats Slack turns "@here", "@channel"
  and "@gail" in the message box into real mentions, so pressing send would notify them. Loft takes the text out
  again and returns `UnsafeText`. `Send` delivers the same text as plain words and notifies nobody that way.
- **`Compose` refuses a text that starts with "/"** with `UnsafeText`, because Slack would run it as a command when
  the user presses send. `Send` delivers the same text literally.
- **`Compose` leaves curly quotes.** Slack turns straight quotes and apostrophes into curly ones in the message box,
  as it does while the user types. `Send` keeps them as they are.
- **`Unconfirmed` should be rare,** as with Talk. Loft gives each message an id and asks the server for it if the
  answer gets lost.
- **Drafts and typing are never in the way.** `Send` doesn't return `DraftInTheWay` or `Busy` for Slack. `Compose`
  still can: it won't leave a chat where the user is editing a message.
- **Names.** People can have a display name and a full name. If neither covers the other, the title is
  "Display Name (Full Name)", and either one finds the person. The user's chat with themselves is "Their Name (you)".
- **One name can match several chats.** A group chat without a name is listed by the names of the others in it, so
  "Gail" can find her direct message and every group chat she is in. Direct messages always come first.
- **`detail`** is the person's Slack user name. Channels and group chats have none.
- **`complete` is usually true.** Loft reads the whole list. Archived channels and closed accounts aren't listed.
- **`NotSignedIn` can come back after every restart.** Some workspaces sign people out when Slack closes, and for Slack,
  quitting Loft counts as closing it. The user then has to sign in to
  Slack in Loft again.
- **`Send` mentions nobody and applies no formatting.** "@gail", "@here" and `*word*` arrive exactly like that.
  Links do work as links.

We haven't tested whether `Send` marks the chat as read.

## Two points for Ari

1. **Same name, no `detail`.** Not every page will offer a `detail`. If two matches share a title
   and either has none, Ari has nothing to ask with. Please don't pick one: say that there are two
   chats with that name, and leave it to the user to open Loft.
2. **A window that appears without focus** isn't something we can count on. Electron's documentation
   says its call for this isn't supported on Wayland, and there the desktop decides which window
   gets focus. If a kind can't be driven while hidden, expect it to lose `"send"`, and perhaps
   `"find"`, rather than show a window.
