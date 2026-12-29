#!/usr/bin/env node
/**
 * Signs in to Certum on one of GitHub's Windows machines, so that electron-builder can sign Loft
 * there. How it is set up is in docs/windows-signing.md.
 *
 * The certificate never leaves Certum. Their program, SimplySign Desktop, makes it look like a smart
 * card in this computer, after somebody has signed in with a code from their phone. The phone works
 * that code out from the text of the QR code it was set up with, and so does this.
 *
 * Certum doesn't describe this anywhere. `/autologin` is in the program but in no manual, so a new
 * version could drop it. That is why the version is fixed: this one is known to work.
 *
 * What it prints is public, like every log of a public repository. The account and the key come from
 * the environment, and neither may end up in an error message.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { appendFileSync, createReadStream, createWriteStream, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const VERSION = '9.4.3.90';
const INSTALLER = `https://files.certum.eu/software/SimplySignDesktop/Windows/${VERSION}/SimplySignDesktop-${VERSION}-64-bit-en.msi`;
const INSTALLER_SHA256 = 'ce2b38ef0124a574bc08e5558726099caac79a7c58b8d3d712f629371fe1bcb7';

/** A release has to be signed. A test build may go without, but half a setup is a mistake. */
export function whatToDo({ CERTUM_USERNAME: user, CERTUM_OTP_URI: key, GITHUB_REF_TYPE: ref }) {
  if (user?.trim() && key?.trim()) return 'sign';
  return ref === 'tag' || user?.trim() || key?.trim() ? 'refuse' : 'skip';
}

/** Reads the text of the QR code, `otpauth://totp/…?secret=…`. */
export function readKey(text) {
  const wrong = new Error('CERTUM_OTP_URI is not the text of the QR code. It starts with otpauth://totp/ and has a secret in it.');
  if (!URL.canParse(text.trim())) throw wrong;
  const uri = new URL(text.trim());
  const secret = uri.searchParams.get('secret')?.toUpperCase().replace(/=+$/, '') ?? '';
  if (uri.protocol !== 'otpauth:' || !/^[A-Z2-7]{16,}$/.test(secret)) throw wrong;
  return {
    secret,
    // Certum uses SHA-256. Most others use SHA-1, which gives other codes.
    algorithm: (uri.searchParams.get('algorithm') ?? 'SHA256').toLowerCase().replace('-', ''),
    digits: Number(uri.searchParams.get('digits') ?? 6),
    period: Number(uri.searchParams.get('period') ?? 30),
  };
}

/** The code for a moment in seconds since 1970, as in RFC 6238. */
export function codeAt({ secret, algorithm, digits, period }, seconds) {
  const bits = [...secret].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const bytes = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(seconds / period)));
  const hash = createHmac(algorithm, bytes).update(counter).digest();
  const number = hash.readUInt32BE(hash.at(-1) & 0x0f) & 0x7fffffff;
  return String(number % 10 ** digits).padStart(digits, '0');
}

/** Certum's certificate among those in this computer. The newest, as a renewed one may sit beside the old. */
export function certificateToUse(certificates, now) {
  return certificates
    .filter((c) => /Certum/.test(c.issuer) && Date.parse(c.from) <= now && now < Date.parse(c.until))
    .sort((a, b) => Date.parse(b.until) - Date.parse(a.until))[0];
}

/** What electron-builder needs to sign with it, and to stop if it can't. */
export function signingOptions(thumbprint) {
  if (!/^[0-9A-F]{40}$/i.test(thumbprint)) throw new Error('That is not the thumbprint of a certificate.');
  return `--config.forceCodeSigning=true --config.win.signtoolOptions.certificateSha1=${thumbprint}`;
}

/** The certificates for signing programs that this computer has the key to. */
export function certificatesHere() {
  const found = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `ConvertTo-Json -Compress -InputObject @(Get-ChildItem Cert:\\CurrentUser\\My -CodeSigningCert |
      Where-Object HasPrivateKey | ForEach-Object { @{ thumbprint = $_.Thumbprint; issuer = $_.Issuer;
      from = $_.NotBefore.ToUniversalTime().ToString('o'); until = $_.NotAfter.ToUniversalTime().ToString('o') } })`,
  ], { encoding: 'utf8' });
  if (found.status !== 0) throw new Error(`Windows did not list its certificates: ${found.stderr}`);
  return JSON.parse(found.stdout);
}

async function install(program) {
  const installer = join(process.env.RUNNER_TEMP, 'SimplySignDesktop.msi');
  console.log(`Installing SimplySign Desktop ${VERSION}`);
  const answer = await fetch(INSTALLER);
  if (!answer.ok) throw new Error(`Certum's server answered ${answer.status} for ${INSTALLER}`);
  await pipeline(Readable.fromWeb(answer.body), createWriteStream(installer));
  const hash = createHash('sha256');
  await pipeline(createReadStream(installer), hash);
  if (hash.digest('hex') !== INSTALLER_SHA256) throw new Error('This is not the SimplySign Desktop that was checked.');

  const { status } = spawnSync('msiexec.exe', ['/i', installer, '/quiet', '/norestart', 'ALLUSERS=1'], { stdio: 'inherit' });
  // 3010 means that it would like a restart, which it works without.
  if ((status !== 0 && status !== 3010) || !existsSync(program)) throw new Error(`SimplySign Desktop did not install (${status}).`);

  // Without these it asks for a PIN in a window that nobody sees.
  for (const [name, value] of Object.entries({ RememberPINinCSP: 1, UnregisterCertificatesOnDisconnect: 0, ShowLoginDialogOnAppRequest: 0, Autostart: 0 })) {
    spawnSync('reg.exe', ['add', 'HKCU\\Software\\Certum\\SimplySign', '/v', name, '/t', 'REG_DWORD', '/d', String(value), '/f']);
  }
}

async function signIn(program, user, key) {
  let used = -1;
  for (let attempt = 1; attempt <= 3; attempt++) {
    // Certum takes each code once, and not after a wrong one. One that is about to end may arrive too late.
    const now = () => Date.now() / 1000;
    while (Math.floor(now() / key.period) === used || key.period - (now() % key.period) < 10) await wait(500);
    used = Math.floor(now() / key.period);
    const code = codeAt(key, now());
    console.log(`::add-mask::${code}`);
    console.log(`Signing in to Certum (${attempt} of 3)`);
    let refused = false;
    const app = spawn(program, ['/autologin', user, code], { detached: true, stdio: 'ignore' });
    app.on('exit', () => { refused = true; });
    app.unref();

    for (const end = Date.now() + 90_000; ; await wait(2000)) {
      const certificate = certificateToUse(certificatesHere(), Date.now());
      if (certificate) return certificate;
      if (refused || Date.now() > end) break;
    }
    app.kill();
  }
  throw new Error('Certum did not let us in, or the account has no valid certificate. Check CERTUM_USERNAME, CERTUM_OTP_URI and whether the certificate has run out.');
}

async function main() {
  const todo = whatToDo(process.env);
  if (todo === 'refuse') throw new Error('A release has to be signed. CERTUM_USERNAME and CERTUM_OTP_URI are both needed, in the environment "signing".');
  if (todo === 'skip') {
    console.log('::warning::CERTUM_USERNAME and CERTUM_OTP_URI are not set, so the installer will not be signed.');
    return;
  }
  const key = readKey(process.env.CERTUM_OTP_URI);
  // GitHub hides the whole text by itself, but not a part of it.
  console.log(`::add-mask::${key.secret}`);

  const program = join(process.env.ProgramFiles, 'Certum', 'SimplySign Desktop', 'SimplySignDesktop.exe');
  if (!existsSync(program)) await install(program);
  const certificate = await signIn(program, process.env.CERTUM_USERNAME.trim(), key);
  const until = certificate.until.slice(0, 10);
  console.log(`Signed in. The certificate is valid until ${until}.`);
  if (Date.parse(certificate.until) - Date.now() < 30 * 24 * 60 * 60 * 1000) {
    console.log(`::warning::The certificate runs out on ${until}. Renew it at Certum.`);
  }
  appendFileSync(process.env.GITHUB_OUTPUT, `options=${signingOptions(certificate.thumbprint)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Certum's program goes on running, and Node would otherwise wait for it.
  main().then(() => process.exit(0), (err) => {
    console.log(`::error::${err.message}`);
    process.exit(1);
  });
}
