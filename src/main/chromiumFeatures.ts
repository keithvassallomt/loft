/**
 * Chromium features Loft turns on that the bundled Chromium leaves off. Empty at present, kept
 * because the Flatpak manifest names this list as where `WebRtcPipeWireCamera` goes once the
 * camera portal path has been tested (see chat.loft.Loft.yml).
 *
 * It used to hold XdgFileTransferPortal, without which a file dragged in from the desktop
 * reached a web app inside the Flatpak as an unreadable host path: a zero-size File that Slack
 * reported as "a type of file not supported by Slack" (measured 2026-11-16, Hyprland +
 * Nautilus). Chromium 150 (Electron 43) shipped that feature off; Chromium 151 switched it on
 * by default (chromium/src d6053371a1) and Electron 45 ships 156, so the entry went. Going
 * back to an Electron older than 45 means putting it back.
 */
export const LOFT_ENABLED_FEATURES: readonly string[] = [];

/** Adds `add` to a comma-separated --enable-features value, keeping whatever was there. */
export function mergeFeatureList(existing: string, add: readonly string[]): string {
  const features = existing.split(',').map((f) => f.trim()).filter(Boolean);
  for (const f of add) if (!features.includes(f)) features.push(f);
  return features.join(',');
}

/** The slice of Electron's `app.commandLine` this needs. */
export interface FeatureCommandLine {
  getSwitchValue(name: string): string;
  appendSwitch(name: string, value?: string): void;
}

/**
 * Must run before the app's `ready` event: Chromium reads its feature list once, at startup.
 * Merges rather than overwrites, because appending a switch that is already present replaces
 * its value, which would silently discard an --enable-features passed on the command line.
 */
export function enableChromiumFeatures(
  commandLine: FeatureCommandLine,
  features: readonly string[] = LOFT_ENABLED_FEATURES,
): void {
  if (features.length === 0) return;
  commandLine.appendSwitch('enable-features', mergeFeatureList(commandLine.getSwitchValue('enable-features'), features));
}
