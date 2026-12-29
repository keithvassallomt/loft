# Signing the installer for Windows

The installer on GitHub is signed with an Open Source Code Signing certificate from [Certum](https://shop.certum.eu/open-source-code-signing-on-simplysign.html). Windows then shows who made Loft instead of "Unknown publisher". The Microsoft Store signs its own package.

Certum keeps the certificate in its own cloud. To use it, somebody signs in to Certum's program, SimplySign Desktop, with a code from their phone. In the release workflow, `scripts/signInToCertum.mjs` does that instead. The phone makes its codes from the text of the QR code it was set up with, and the script has the same text.

Certum doesn't document this. It works because SimplySign Desktop has an option called `/autologin`, which no manual mentions. The script therefore installs one fixed version of the program. If Certum ever stops this from working, the release fails before anything is published, and the installer has to be signed by hand.

Until there is a certificate, releases go out with an unsigned installer, and Windows says "Unknown publisher".

## Setting it up

1. Order "Open Source Code Signing in the Cloud" and go through the [identity check](https://support.certum.eu/en/code-signing-required-documents/).
2. When the certificate has been issued, Certum sends two emails, one with a link and one with a code. They lead to a page with a QR code. **Before scanning it, save a picture of it.** The text in it can't be read out of the phone afterwards.
3. Scan it with the SimplySign app as well, for signing by hand.
4. In the repository's settings on GitHub, create an environment called `signing`. Under "Deployment branches and tags", allow only the branch `main` and the tags `v*`.
5. Add two secrets to that environment:
   - `CERTUM_USERNAME`: the email address of the SimplySign account.
   - `CERTUM_OTP_URI`: the text of the QR code, all of it. It starts with `otpauth://totp/`.
6. Delete the picture, and keep the text in a password manager.
7. Start the `windows` workflow by hand, on `main`. It builds and signs the installer, checks the signatures and publishes nothing.

**Whoever has both secrets can sign programs in the owner's name.** If they get out, get a new QR code from Certum, which makes the old one useless. If somebody may have signed something with them, Certum's terms also demand that the certificate is revoked.

## What the workflow does

- With both secrets, it signs `Loft.exe`, `loft-helper.exe`, the uninstaller and the installer, and fails if any of that goes wrong.
- Without them, it leaves the installer unsigned and says so in a warning, in a release too. With only one of them, it fails.
- When the certificate has less than 30 days left, it says so in a warning.

The certificate lasts about a year. A renewed one in the same SimplySign account is picked up by itself.

Windows may still warn about a signed installer, until enough people have installed Loft.
