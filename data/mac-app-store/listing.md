# The Mac App Store page

What goes into each field in App Store Connect. The texts name none of the services, and never call Loft a browser. The
people, chats and pictures in the screenshots are made up.

## Name (30 characters)

```text
Loft Chat
```

As in the Microsoft Store. "Loft" was taken. On the Mac the app itself is called Loft.

## Subtitle (30 characters)

```text
Your chats in one window
```

## Promotional text (170 characters)

```text
Your messaging services side by side when you need them, and in the menu bar when you don't. Loft tells you when something new arrives.
```

## Description (4,000 characters)

```text
Loft puts the messaging services you use in one window, with the notifications, unread counts and menu bar icon you expect from a Mac app. You need an internet connection and your own account with each service you add.

Loft supports six services, which you can see in the screenshots. Add the ones you use and sign in. They keep running when you close the window, so messages and calls still reach you.

ONE WINDOW FOR ALL OF THEM
The sidebar lists your services and shows which ones have something unread. Click one to open it, or put several side by side in a grid and drag the borders to resize them. A service can also have a window of its own. You can pin the chats you use most to the sidebar.

MORE THAN ONE ACCOUNT
Add the same service twice, for example for home and for work. Each account has its own login, name and icon.

NOTIFICATIONS
A notification shows who wrote to you, and clicking it opens the chat. An incoming call stays on screen until it stops ringing. If you allow Loft to know when a Focus is on, it keeps chats and calls quiet for as long. You can also silence one service, or all of them, from the menu bar.

CALLS AND SCREEN SHARING
Make voice and video calls in Loft wherever the service offers them on the web. When you share your screen, macOS asks which screen or window the others may see.

MADE FOR THE MAC
Loft can start when you log in and wait in the menu bar until you need it. It is in the Dock only while one of its windows is open, and it follows your light or dark appearance.

YOUR PRIVACY
Loft has no servers of its own, shows no ads and collects nothing about you. Your messages go straight from your Mac to the service you write them in, and that service's privacy policy applies. Another app, such as an assistant, can send messages through Loft only if you switch this on and approve the app.

Loft is open source, under the GNU General Public License.

Loft is an independent app. It is not affiliated with, sponsored by or endorsed by any of the services you can use in it. Their names and logos belong to their owners.
```

## Keywords (100 bytes)

Apple allows no names of other apps or companies here.

```text
messaging,all in one,multiple accounts,team chat,video calls,side by side,notifications,inbox
```

## Links

| Field | Address |
|---|---|
| Support URL | `https://github.com/keithvassallomt/loft/issues` |
| Marketing URL | `https://loft.chat` |
| Privacy Policy URL | `https://loft.chat/privacy.html` |

## Copyright

```text
2026 Keith Vassallo
```

## Screenshots

In `screenshots/`, in this order. All are 2880 x 1800 and without transparency, as Apple asks. There is no field for captions.
The background is the sky of the DMG's window (`assets/dmg/sky.webp`), blurred.

| File | What it shows |
|------|---------------|
| `1-grid.png` | The grid, with four services side by side |
| `2-one-service.png` | One service open, and what is unread in the others in the sidebar |
| `3-work.png` | A work chat, with private ones pinned to the sidebar |
| `4-dark.png` | Dark mode |
| `5-add-a-service.png` | All six services, and a second account of one already added |
| `6-settings.png` | An account's name, icon and when it opens |

## The rest

| Question | Answer |
|---|---|
| Category | Social Networking, the same as in the app. Second: Productivity |
| Price | Free |
| Countries | All except China mainland, which blocks most of the services and wants a security assessment of apps with encrypted chats |
| Age rating, in-app controls | None |
| Age rating, capabilities | Messaging and Chat: yes. Unrestricted Web Access: no, since Loft opens only the services in its list, and links in messages open outside it. User-Generated Content, Social Media, Shared Location, Advertising: no |
| Age rating, everything else | None |
| Release | Automatically, after the review |

These three are statements by the owner, so what is here is only a suggestion:

- **App privacy: "Data Not Collected".** Neither Loft nor any code in it sends data to its maker or to partners of its
  maker. The services do collect data, but as services the user has an account with. Apple's page on this says that what is
  collected through web pages in an app counts, unless the app opens the web in general. The makers of IM+ and
  All-in-One Messenger Hub, which open the same kind of pages, declare only what they collect themselves.
- **Encryption: standard algorithms, in addition to those in macOS.** Chromium brings its own. Nothing has to be handed in
  for that, except the French declaration, which is in [`data/french-encryption-declaration/`](../french-encryption-declaration/form.md).
- **Trader status in the EU.** Loft is free, without ads or purchases. A trader's address and phone number are shown in the store.

## Notes for the reviewer (4,000 bytes)

The address, user names and passwords are only in App Store Connect. The first account also goes into "Sign-in required".

```text
Loft shows the messaging services a user already has an account with, together in one window. It adds what their web pages can't do by themselves: notifications that open the right chat, incoming calls that stay on screen, unread counts, an icon in the menu bar, several accounts side by side, and silence during a Focus.

HOW TO TRY IT
Please use NextCloud Talk, which I run on a server of my own. The other five services belong to other companies, some of which forbid sharing accounts, so I can't give you one there. They work in the same way.
1. Open Loft and add NextCloud Talk. Enter the server address: ADDRESS
2. Sign in with the account under "Sign-in required" and open the chat with "reviewer2".
3. Open the same address in Safari and sign in as reviewer2, password PASSWORD. Write to "reviewer". Loft shows a notification, and an unread count if it isn't in front.
4. A call from Safari rings in Loft. macOS asks for the microphone and the camera only once you answer.

WHAT LOFT OPENS
Only the web addresses of the six services in its list, each with a login of its own, as the services publish them. There is no address bar, and links in messages open in the user's default browser. Loft is independent of the services and says so in its description.

WHAT IT ASKS FOR
- Camera and microphone: calls and voice messages.
- Focus status: so that chats and calls are quiet while a Focus is on. Everything else works without it.
- Incoming network connections: calls connect directly between the two sides.
- The app group: Loft's own processes use it, and other apps on this Mac can connect there to write a message through Loft. That is off until the user switches it on in Loft's settings and approves the app with a code.
```
