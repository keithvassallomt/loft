/** Enforce each service's opt-in launcher flag: write the .desktop for services that want one,
 *  remove it for those that do not. Per-id try/catch so one unwritable entry can't skip the rest. */
export function reconcileServiceLaunchers(
  ids: string[],
  wants: (id: string) => boolean,
  ops: { write: (id: string) => void; remove: (id: string) => void },
): void {
  for (const id of ids) {
    try { (wants(id) ? ops.write : ops.remove)(id); }
    catch (err) { console.error(`Launcher self-heal failed for ${id}:`, err); }
  }
}
