import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error: a script without types
import { certificateToUse, codeAt, readKey, signingOptions, whatToDo } from '../scripts/signInToCertum.mjs';

const root = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(root, path), 'utf8');
// The key from RFC 6238: '1234567890' three times and '12'.
const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA';
const QR = `otpauth://totp/Certum:somebody%40example.com?secret=${SECRET}&issuer=Certum&algorithm=SHA256&digits=6&period=30`;

describe('the code for signing in to Certum', () => {
  it.each([
    [59, '46119246'],
    [1111111109, '68084774'],
    [1234567890, '91819424'],
    [20000000000, '77737706'],
  ])('is the one from RFC 6238 at %i seconds', (seconds, code) => {
    expect(codeAt({ ...readKey(QR), digits: 8 }, seconds)).toBe(code);
  });

  it('has six digits, zeros in front included', () => {
    expect(codeAt(readKey(QR), 59)).toBe('119246');
    expect(codeAt(readKey(QR), 1111111109)).toBe('084774');
  });

  it('is made with SHA-256 if the QR code does not say', () => {
    expect(readKey(`otpauth://totp/x?secret=${SECRET}`)).toEqual({ secret: SECRET, algorithm: 'sha256', digits: 6, period: 30 });
  });

  it.each(['123456', 'https://example.com/?secret=' + SECRET, 'otpauth://totp/x', 'otpauth://totp/x?secret=18'])(
    'cannot be made from %s, and the error does not repeat it', (text) => {
      expect(() => readKey(text)).toThrow(/CERTUM_OTP_URI/);
      try { readKey(text); } catch (err) { expect((err as Error).message).not.toContain(text); }
    });
});

describe('whether to sign', () => {
  const both = { CERTUM_USERNAME: 'somebody@example.com', CERTUM_OTP_URI: QR };

  it('signs whenever it can', () => {
    expect(whatToDo({ ...both, GITHUB_REF_TYPE: 'tag' })).toBe('sign');
    expect(whatToDo({ ...both, GITHUB_REF_TYPE: 'branch' })).toBe('sign');
  });

  it('never lets a release out unsigned, but a test build', () => {
    // GitHub passes a secret that doesn't exist as an empty text.
    expect(whatToDo({ CERTUM_USERNAME: '', CERTUM_OTP_URI: '', GITHUB_REF_TYPE: 'tag' })).toBe('refuse');
    expect(whatToDo({ CERTUM_USERNAME: '', CERTUM_OTP_URI: '', GITHUB_REF_TYPE: 'branch' })).toBe('skip');
  });

  it('takes half a setup for a mistake', () => {
    expect(whatToDo({ ...both, CERTUM_OTP_URI: '', GITHUB_REF_TYPE: 'branch' })).toBe('refuse');
    expect(whatToDo({ ...both, CERTUM_USERNAME: '', GITHUB_REF_TYPE: 'branch' })).toBe('refuse');
  });
});

describe('the certificate to sign with', () => {
  const issuer = 'CN=Certum Code Signing 2021 CA, O=Asseco Data Systems S.A., C=PL';
  const old = { thumbprint: 'A'.repeat(40), issuer, from: '2026-01-05T00:00:00Z', until: '2027-01-05T00:00:00Z' };
  const renewed = { thumbprint: 'B'.repeat(40), issuer, from: '2026-12-20T00:00:00Z', until: '2027-12-20T00:00:00Z' };
  const other = { ...renewed, thumbprint: 'C'.repeat(40), issuer: 'CN=Somebody else' };

  it('is the newest valid one from Certum', () => {
    expect(certificateToUse([other, old, renewed], Date.parse('2027-01-01T00:00:00Z'))).toBe(renewed);
    expect(certificateToUse([old, renewed], Date.parse('2026-06-01T00:00:00Z'))).toBe(old);
    expect(certificateToUse([old, other], Date.parse('2027-06-01T00:00:00Z'))).toBeUndefined();
  });

  it('goes to electron-builder only if it looks like a thumbprint', () => {
    expect(signingOptions(old.thumbprint)).toBe(
      `--config.forceCodeSigning=true --config.win.signtoolOptions.certificateSha1=${old.thumbprint}`);
    expect(() => signingOptions('A'.repeat(40) + ' && whoami')).toThrow();
  });
});

describe('the workflow for Windows', () => {
  const workflow = read('.github/workflows/windows.yml');
  const steps = workflow.split(/\n(?= {6}- )/);

  it('shows the secrets only to the step that signs in', () => {
    const withSecrets = steps.filter((step) => step.includes('${{ secrets.'));
    expect(withSecrets).toHaveLength(1);
    expect(withSecrets[0]).toContain('run: node scripts/signInToCertum.mjs');
  });

  it('is part of a release, which waits for it', () => {
    const release = read('.github/workflows/release.yml');
    expect(release).toMatch(/uses: \.\/\.github\/workflows\/windows\.yml\n(?: +#.*\n)* +secrets: inherit/);
    expect(release).toContain('needs: windows');
  });

  it('can be started by hand without publishing anything', () => {
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(workflow).not.toContain('gh-release');
  });

  it('signs the installer, but not the package for the Store', () => {
    const build = (target: string): string => steps.find((s) => s.includes(`--win ${target}`))!;
    expect(build('nsis')).toContain('steps.certum.outputs.options');
    expect(build('appx')).not.toContain('certum');
  });
});
