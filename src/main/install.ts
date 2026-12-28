import { rmSync } from 'node:fs';
import type { ServiceKind } from './registry';
import type { LoftConfig, ServiceConfig } from './config';
import {
  allocateInstanceId, allocateInstanceName, defaultInstanceName, instanceNumber,
  listInstances, resolveInstance, type ServiceInstance,
} from './instances';
import { deployInstanceIcon, pickVariantFor, removeInstanceIcon } from './icons';
import { partitionDir } from './paths';

type Env = NodeJS.ProcessEnv;

export function removePartitionData(id: string, env: Env = process.env): void {
  // Retries because Windows can hold on to a file for a moment after its program has gone.
  rmSync(partitionDir(id, env), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

/**
 * Delete the login data of accounts removed during the last run.
 *
 * Not while Loft is running: Chromium keeps an account's session open until Loft quits, whether
 * or not a page uses it. Deleting the folder under it leaves the old login working, and a new
 * one made after adding the service again is written to files that no longer have a name, so it
 * is gone at the next start. On Windows the folder can't be deleted then at all. So removing an
 * account signs it out at once (index.ts, `session.clearData`) and the folder goes here, before
 * anything has opened a session.
 *
 * `trusted` is false for settings restored from the backup. They are older than the logins on
 * disk, and an account on that list may have been added again since, so the list is dropped.
 *
 * @returns whether the config changed.
 */
export function deleteRemovedPartitions(
  cfg: LoftConfig, trusted: boolean, env: Env = process.env,
): boolean {
  const ids = cfg.deletePartitions;
  if (!ids) return false;
  const left = trusted ? ids.filter((id) => {
    try {
      removePartitionData(id, env);
      return false;
    } catch (err) {
      console.error(`Could not delete ${id}'s login data; trying again next time:`, err);
      return true;
    }
  }) : [];
  if (left.length) cfg.deletePartitions = left;
  else delete cfg.deletePartitions;
  return left.length !== ids.length;
}

/** An account that is back keeps its folder. */
function keepPartition(id: string, cfg: LoftConfig): void {
  const left = cfg.deletePartitions?.filter((x) => x !== id) ?? [];
  if (left.length) cfg.deletePartitions = left;
  else delete cfg.deletePartitions;
}

/**
 * Install one account of a kind and return it.
 *
 * `kind` is stored even for the first instance, where it is derivable: an explicit field
 * is what makes a hand-read config say which app an id belongs to. `name` is stored only
 * when the derived default is already taken — leaving it absent keeps a future registry
 * rename propagating. `icon` is stored whenever it is not the brand, because an
 * auto-picked colour is not stable as siblings come and go.
 *
 * New accounts are launcher-less (spec 09 Q2 / 09c-3); a `.desktop` is opt-in from the
 * service's own settings.
 */
export function addInstance(
  kind: ServiceKind,
  cfg: LoftConfig,
  opts: { customUrl?: string; variants?: string[]; iconSourceDir: string; env?: Env },
): ServiceInstance {
  const id = allocateInstanceId(kind.id, cfg);
  const n = instanceNumber(id, kind.id);

  const entry: ServiceConfig = { kind: kind.id };
  if (opts.customUrl !== undefined) entry.customUrl = opts.customUrl;

  if (n > 1) {
    // Two accounts of a kind wearing the same logo are indistinguishable in the rail,
    // the tray and the app grid — so the second one gets a colour without being asked.
    const used = listInstances(cfg).filter((i) => i.kind === kind.id).map((i) => i.icon);
    const colour = pickVariantFor(used, opts.variants ?? []);
    if (colour) entry.icon = colour;
  }

  const name = allocateInstanceName(kind.displayName, n, cfg);
  if (name !== defaultInstanceName(kind.displayName, n)) entry.name = name;

  cfg.services[id] = entry;
  keepPartition(id, cfg);
  const inst = resolveInstance(id, cfg)!;
  deployInstanceIcon(inst, { env: opts.env, iconSourceDir: opts.iconSourceDir });
  return inst;
}

/**
 * Take an EXISTING partition back into the config under the id it already has.
 *
 * The difference from addInstance is the id, and it is the whole point: a partition is
 * bound to its directory name, so re-adding `whatsapp-2` through addInstance would
 * allocate `whatsapp` (the lowest free id) and hand the account a different, empty
 * session. Everything else — entry shape, the colour a second account of a kind gets,
 * the icon deployment — is deliberately identical, so an adopted service is
 * indistinguishable from one added by hand.
 *
 * The caller has already checked that nothing claims this id (see findAdoptable).
 */
export function adoptInstance(
  id: string,
  kind: ServiceKind,
  cfg: LoftConfig,
  opts: { customUrl?: string; variants?: string[]; iconSourceDir: string; env?: Env },
): ServiceInstance {
  const n = instanceNumber(id, kind.id);

  const entry: ServiceConfig = { kind: kind.id };
  if (opts.customUrl !== undefined) entry.customUrl = opts.customUrl;

  if (n > 1) {
    const used = listInstances(cfg).filter((i) => i.kind === kind.id).map((i) => i.icon);
    const colour = pickVariantFor(used, opts.variants ?? []);
    if (colour) entry.icon = colour;
  }

  const name = allocateInstanceName(kind.displayName, n, cfg);
  if (name !== defaultInstanceName(kind.displayName, n)) entry.name = name;

  cfg.services[id] = entry;
  keepPartition(id, cfg);
  const inst = resolveInstance(id, cfg)!;
  deployInstanceIcon(inst, { env: opts.env, iconSourceDir: opts.iconSourceDir });
  return inst;
}

/** `deleteData` only marks the login data: deleteRemovedPartitions deletes it. */
export function removeInstance(
  inst: ServiceInstance,
  cfg: LoftConfig,
  deleteData: boolean,
  removeLauncher: (inst: ServiceInstance) => void,
  env: Env = process.env,
): void {
  removeLauncher(inst);
  removeInstanceIcon(inst.id, env);
  delete cfg.services[inst.id];
  if (deleteData) cfg.deletePartitions = [...new Set([...(cfg.deletePartitions ?? []), inst.id])];
}
