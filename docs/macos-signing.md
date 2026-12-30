# Signing Loft for Macs

There are two versions: the DMG on GitHub, and the package for the Mac App Store. Each has certificates of its own.

## The DMG

macOS only opens an app from the web without complaint if two things are true: it is signed with a Developer ID certificate, and Apple has scanned it. Apple calls the second one notarizing. It is automatic, takes a few minutes and isn't the App Store's review.

`.github/workflows/macos.yml` does both, for a release or when started by hand, and by hand it publishes nothing.

### Setting it up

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

### What belongs together

- `build/loft.provisionprofile` is Apple's permission for Loft to ask about Focus. It is tied to one certificate and to the app ID `chat.loft.Loft`. A new certificate needs a new profile, or macOS won't start Loft. The certificate runs out in February 2031.
- `build/entitlements.mac.plist` and the workflow both name the team, `W4SF9AYV8T`.
- When Apple changes its developer agreement, notarizing fails until the owner has accepted it on [developer.apple.com](https://developer.apple.com/account).
- App-specific passwords stop working when the Apple account's own password is changed.

### The picture in the DMG's window

`scripts/rasterize-icons.sh` makes it from the sky and the pigeon in `assets/dmg`. The pigeon flies from Loft to the Applications folder, so when the two move in `electron-builder.yml`, it has to move too. Finder writes their names in black on any picture, also in dark mode, which is why the sky is bright there.

## The package for the App Store

The same workflow builds it after the DMG and keeps it as an artifact. It never goes on the release page, because macOS only starts it once it comes from the App Store or TestFlight. `mas` in `electron-builder.yml` says what is different in it, mainly Apple's sandbox.

In a release, the workflow also sends it to App Store Connect. By hand it does that only with "Send the package to App Store Connect too" ticked. There, only the owner sees it at first: in TestFlight, which needs no review for the owner's own account, and when submitting it. Without the two secrets below there is no package, and a release goes out without it.

### Setting it up

1. In Keychain Access, choose Certificate Assistant and then "Request a Certificate From a Certificate Authority", and save the request to disk.
2. In the [Apple developer account](https://developer.apple.com/account/resources/certificates/add), make a certificate of the type "Mac Installer Distribution" with it. Download it and open it. The package is signed with this one, and Loft inside it with "Apple Distribution", which is made the same way. If Keychain Access doesn't trust one of them, install Apple's own "Worldwide Developer Relations - G3" from [apple.com/certificateauthority](https://www.apple.com/certificateauthority/).
3. [Make a profile](https://developer.apple.com/account/resources/profiles/add) of the type "Mac App Store Connect" for `chat.loft.Loft` and the certificate "Apple Distribution". Save it as `build/loft-store.provisionprofile`.
4. In Keychain Access, select "Apple Distribution" and "3rd Party Mac Developer Installer" together under "My Certificates", and export both into one `.p12` file with a password.
5. Add two secrets to the environment `signing`, in the same way as for the DMG:
   - `APPLE_STORE_CERTIFICATE`: the `.p12` file as text.
   - `APPLE_STORE_CERTIFICATE_PASSWORD`: its password.
6. In [App Store Connect](https://appstoreconnect.apple.com/apps), add an app for macOS with the bundle ID `chat.loft.Loft`. Its Apple ID, a number, is `APP_ID` in the workflow.

### What to know

- Both certificates run out after a year: "Apple Distribution" at the end of March 2027, and the profile with it, and the other one at the end of December 2027. The App Store keeps Loft then, but takes no new version until there are new ones, with a new profile. A release still goes out then, but its last job, `app-store`, fails and says so. Renew them as above, replace the two secrets, and start the `macos` workflow by hand on `main` with the box ticked.
- A package can also be refused after it has arrived, while App Store Connect processes it. The workflow doesn't see that. Apple writes an email.
- The App Store takes each build number once, so the workflow makes it from the date and time.
- France wants a declaration about Loft's encryption, and Apple wants to see the answer. What to put into it is in [`data/french-encryption-declaration/form.md`](../data/french-encryption-declaration/form.md).
- What goes on Loft's page there is in [`data/mac-app-store/listing.md`](../data/mac-app-store/listing.md).
