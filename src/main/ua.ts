import { basics } from './platform';

// Keep in step with the Chromium major that Electron bundles (Electron 45 → Chromium 156).
export const CHROME_VERSION = '156.0.8078.129';

export function chromeUserAgent(version: string = CHROME_VERSION): string {
  return (
    `Mozilla/5.0 (${basics.userAgentSystem}) AppleWebKit/537.36 ` +
    `(KHTML, like Gecko) Chrome/${version} Safari/537.36`
  );
}
