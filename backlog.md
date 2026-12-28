# Backlog

- [ ] Not started
- [/] In progress
- [x] Done

When an item ships, remove it and make sure `CHANGELOG.md` covers it.

## Loft on Windows

- [x] List the Linux-only parts, settle the decisions and write the plan
- [x] Try the two riskiest parts on a real Windows PC
- [x] Stage 1: Move the Linux parts into their own folder
- [x] Stage 2: Loft opens on Windows
- [x] Stage 3: Notifications, Do Not Disturb and start at login
- [x] Stage 4: Screen sharing
- [x] Stage 5: Connected Apps
- [ ] Stage 6: Microsoft Store
  - [x] Open a developer account
  - [x] Reserve the name, Loft Chat
  - [x] Decide the name shown in Windows: Loft
  - [x] Decide what to do about the services' logos inside Loft: keep them
  - [x] Decide what happens when Windows lets Loft start at login but no service is set to: same as Linux
  - [ ] Build the package
  - [ ] List the services when right-clicking Loft on the taskbar
  - [ ] Build the package in the release workflow
  - [ ] Test the package on the VM, including start at login
  - [ ] Write the privacy policy
  - [ ] Prepare demo logins for the reviewer
  - [ ] Write the listing
  - [ ] Submit
- [ ] Stage 7: Installer on GitHub
  - [ ] Build an unsigned installer
  - [ ] Show an update notice with a download link
  - [ ] Release it
  - [ ] Add a code signing policy to the home page and download page
  - [ ] Turn on two-factor login for GitHub and SignPath
  - [ ] Apply to SignPath

## Loft on macOS

- [x] Get an Apple developer account
- [ ] Write the plan

## Notifications for incoming calls

- [x] Log what each of the six services does when a call comes in
- [x] Show a notification for an incoming call
- [x] Take it away when the call is answered or stops ringing
- [x] Make sure the ringtone can be heard
- [x] Decide whether a call gets through Do Not Disturb: no
- [x] Try a real call in each service

## Connected Apps: answer `NotSignedIn` in every service

- [x] Confirm the cause
- [x] Answer `NotSignedIn` instead of `Timeout`
- [x] Send a message through each of the six services to check the change

## npm audit

- [x] Fix the vulnerabilities in `node_modules` and `package-lock.json`