export interface CliArgs {
  service?: string;
  verbose: boolean;
  minimized: boolean;
  /** Close the Loft that is running, and do nothing else. The Windows installer needs it, because
   *  it can't replace files in use, and stopping Loft by force can damage saved logins. */
  quit: boolean;
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { service: undefined, verbose: false, minimized: false, quit: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--verbose' || a === '-v') args.verbose = true;
    else if (a === '--minimized') args.minimized = true;
    else if (a === '--quit') args.quit = true;
    else if (a.startsWith('--service=')) args.service = a.slice('--service='.length);
    else if (a === '--service' && i + 1 < argv.length && !argv[i + 1].startsWith('--')) args.service = argv[++i];
  }
  return args;
}

/**
 * What a second launch asks the running Loft to do.
 *
 * `--minimized` means the same here as on a first launch: nothing comes on screen. It is what
 * the D-Bus service file starts, so a second launch is not always a person at the keyboard: a
 * call that arrives while Loft is still starting makes the bus launch it again.
 */
export type SecondLaunchAction = 'show-service' | 'show-window' | 'load-service' | 'nothing';

export function secondLaunchAction(i: { minimized: boolean; hasService: boolean }): SecondLaunchAction {
  if (i.minimized) return i.hasService ? 'load-service' : 'nothing';
  return i.hasService ? 'show-service' : 'show-window';
}
