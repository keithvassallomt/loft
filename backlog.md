# Backlog

What we plan to build next. Update the marks here as the work happens, not afterwards. When an
item ships, remove it and make sure `CHANGELOG.md` covers it.

- [ ] Not started
- [/] In progress
- [x] Done

## Items

- [ ] [Loft on Windows](#loft-on-windows)
- [ ] [Loft on macOS](#loft-on-macos)

---

## Loft on Windows

Electron and the web pages carry over. The parts around them are written for Linux: tray,
notifications, start at login, launchers, window focus and packaging. Connected Apps uses D-Bus, so
it would need another way in.

- [ ] List every Linux-only part, and decide how to separate it from the shared code (this also
      serves macOS)
- [ ] Write the plan

## Loft on macOS

The same Linux-only parts need replacing. macOS also expects apps to be signed and notarised by
Apple, and asks the user for permission to use the camera, microphone and screen.

- [ ] Reuse the separation done for Windows, or do it here if macOS comes first
- [ ] Decide whether to pay for an Apple developer account, which signing needs
- [ ] Write the plan
