/** Which tray to use on Linux. `auto` picks by desktop. */
export type TrayBackend = 'auto' | 'gnome-panel' | 'sni';

/** Per-service auto-open mode. Absent on disk = 'disabled'. */
export type AutoOpen = 'disabled' | 'login' | 'launch';

export interface HubService {
  id: string;
  /** Registry kind — what the icon swatches and the badge parser belong to. */
  kind: string;
  displayName: string;
  selfHosted: boolean;
  /** A server address is mandatory (no usable default). Talk yes, Element no. */
  serverRequired: boolean;
  /** The URL used when no customUrl is set — named in the "leave blank to use…" hint so
   *  the renderer never hardcodes a service's default. */
  defaultUrl: string;
  running: boolean;
  visible: boolean;
  badge: number;
  badgesEnabled: boolean;
  dnd: boolean;
  autoOpen: AutoOpen;
  customUrl: string;
  launcher: boolean;
  /** 'brand' | a variant colour key | 'custom'. */
  icon: string;
  /** Colour keys this account's kind ships, for the swatch row. */
  variants: string[];
}

/** A supported app, for the two Add galleries. `instanceCount` is 0 for "Add a
 *  service" and ≥1 for "Add another". */
export interface HubKind {
  id: string;
  displayName: string;
  selfHosted: boolean;
  serverRequired: boolean;
  defaultUrl: string;
  instanceCount: number;
}

/**
 * Which remediation the autostartBlocked warning should offer. Decided in main
 * (autostartFixFor), because only main knows whether this is a Flatpak and which desktop it
 * is running on; the wording lives in the renderer with the rest of the UI copy.
 */
export type AutostartFix = 'gnome' | 'flatpak' | 'native' | 'windows' | 'macos';

/** Settings that exist only on some systems. False means: leave it out. */
export interface HubFeatures {
  /** A choice between tray styles. */
  trayStyles: boolean;
  /** A launcher for one service in the system's app list. */
  launchers: boolean;
}

/** A version of Loft newer than this one, and the page to get it from. */
export interface NewVersion { version: string; url: string }

export interface HubUpdates {
  /** The user's setting: whether Loft looks for one. */
  check: boolean;
  available: NewVersion | null;
}

export interface HubGlobals {
  features: HubFeatures;
  trayBackend: TrayBackend;
  autostartBlocked: boolean;
  /** Only meaningful while autostartBlocked is true. */
  autostartFix: AutostartFix;
  debug: boolean;
  iconEpoch: number;
  connectedApps: HubConnectedApps;
  /** Null where a store or a package manager updates Loft, and it doesn't look itself. */
  updates: HubUpdates | null;
}

/** Why a pairing code stopped working without being used. */
export type PairingEnded = 'expired' | 'too-many-tries';

/** Connected Apps, as the settings page sees it. Never carries a token or its hash. */
export interface HubConnectedApps {
  enabled: boolean;
  apps: { id: string; name: string; pairedAt: number }[];
  /** The one-time code on show, or null. `expiresAt` is milliseconds since the epoch. */
  pairing: { code: string; expiresAt: number } | null;
  pairingEnded: PairingEnded | null;
}
export interface HubState { services: HubService[]; kinds: HubKind[]; globals: HubGlobals; }

/** Result of an operation the user can get wrong. */
export interface OpResult { ok: boolean; error?: string }

export interface ServicePatch {
  autoOpen?: AutoOpen;
  badgesEnabled?: boolean;
  dnd?: boolean;
  customUrl?: string;
  launcher?: boolean;
}
export interface GlobalPatch {
  trayBackend?: TrayBackend;
  debug?: boolean;
  connectedApps?: boolean;
  checkUpdates?: boolean;
}
export interface RecoverOpts { clearCaches: boolean }
