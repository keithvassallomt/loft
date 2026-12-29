# Signing the DMG for Macs

macOS only opens an app from the web without complaint if two things are true: it is signed with a Developer ID certificate, and Apple has scanned it. Apple calls the second one notarizing. It is automatic, takes a few minutes and isn't the App Store's review.

`.github/workflows/macos.yml` does both, for a release or when started by hand, and by hand it publishes nothing.

## Setting it up

This takes a paid Apple developer account.

1. On the Mac with the certificate, open Keychain Access. Under "My Certificates", export "Developer ID Application" as a `.p12` file, with a password.
2. Create an app-specific password for the Apple account at [account.apple.com](https://account.apple.com), or use one that another project already has.
3. In the repository's settings on GitHub, add four secrets to the environment `signing`. [windows-signing.md](windows-signing.md) says how to create that environment.
   - `APPLE_CERTIFICATE`: the `.p12` file as text, made with `base64 -i`.
   - `APPLE_CERTIFICATE_PASSWORD`: the password of that file.
   - `APPLE_ID`: the email address of the Apple account.
   - `APPLE_PASSWORD`: the app-specific password.
4. Delete the `.p12` file.
5. Start the `macos` workflow by hand, on `main`.

**Whoever has the certificate and its password can sign programs in the owner's name.** If they get out, revoke the certificate in the Apple developer account.

## What belongs together

- `build/loft.provisionprofile` is Apple's permission for Loft to ask about Focus. It is tied to one certificate and to the app ID `chat.loft.Loft`. A new certificate needs a new profile, or macOS won't start Loft. The certificate runs out in February 2031.
- `build/entitlements.mac.plist` and the workflow both name the team, `W4SF9AYV8T`.
- When Apple changes its developer agreement, notarizing fails until the owner has accepted it on [developer.apple.com](https://developer.apple.com/account).
- App-specific passwords stop working when the Apple account's own password is changed.

## The picture in the DMG's window

`scripts/rasterize-icons.sh` makes it from the sky and the pigeon in `assets/dmg`. The pigeon flies from Loft to the Applications folder, so when the two move in `electron-builder.yml`, it has to move too. Finder writes their names in black on any picture, also in dark mode, which is why the sky is bright there.
