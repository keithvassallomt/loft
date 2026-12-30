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
- [x] Stage 6: Microsoft Store
  - [x] Open a developer account
  - [x] Reserve the name, Loft Chat
  - [x] Decide the name shown in Windows: Loft
  - [x] Decide what to do about the services' logos inside Loft: keep them
  - [x] Decide what happens when Windows lets Loft start at login but no service is set to: same as Linux
  - [x] Build the package
  - [x] List the services when right-clicking Loft on the taskbar
  - [x] Build the package in the release workflow
  - [x] Test the package on the VM, including start at login
  - [x] Write the privacy policy
  - [x] Prepare demo logins for the reviewer
  - [x] Write the listing
  - [x] Submit
- [/] Stage 7: Installer on GitHub
  - [/] Build the installer
  - [/] Show an update notice with a download link
  - [/] Sign it in the release workflow
  - [/] Buy the Certum certificate and pass the identity check
  - [ ] Give the release workflow the certificate
  - [ ] Try the signing without a release
  - [x] Release it

## Loft on macOS

- [x] Get an Apple developer account
- [x] Write the plan
- [x] Try the riskiest parts on a real Mac
  - [x] Tell whether a Focus is on
  - [x] Keep a call notification up until the ringing ends
  - [x] Share a screen with sound
- [x] Stage 1: Loft opens on macOS
  - [x] Keep settings and logins in the usual Mac folder
  - [x] Mac window buttons, on the left
  - [x] Application menu with the usual shortcuts
  - [x] Menu bar icon
  - [x] Dock icon with the unread count, and the services on right-click
  - [x] Dock icon only while a window is open
  - [x] Mac app icon
  - [x] Signed test builds
- [x] Stage 2: Notifications, Focus and start at login
- [/] Stage 3: Calls and screen sharing
  - [ ] Move to Electron 46
- [x] Stage 4: Connected Apps
- [/] Stage 5: DMG on GitHub
  - [x] Create the signing certificate
  - [x] A picture for the DMG's window
  - [x] Build, sign and notarize the DMG in the release workflow
  - [x] Give the release workflow the certificate
  - [x] Try the workflow without a release
  - [/] Show an update notice with a download link
  - [x] Release it
- [/] Stage 6: Mac App Store
  - [/] Get Loft and Connected Apps working in Apple's sandbox
  - [x] Build the package in the release workflow
  - [x] Write the listing and prepare demo logins
  - [x] Make the French encryption declaration
  - [ ] Submit

## README

- [x] Update, since it's no longer linux only.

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