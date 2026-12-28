import { words } from '../../shared/chatMatch';
import type { ChatEntry, ChatList } from '../../shared/messagingWire';
import { reactProp } from '../conversation/whatsappJid';
import { caretToEnd, DRAFT_SETTLE_MS, POLL_MS, takeBack, type Editor, type Win } from './box';
import { CONNECT_MS, lastCheck, notConnected } from './connection';
import { PageError, type JobContext, type MessagingPage } from './page';
import { request } from './request';

/**
 * Finding a chat, writing in it and sending on Slack, in a page nobody can see.
 *
 * Slack's server has a documented interface, and its own page uses it with a key it keeps in the
 * browser. Finding and sending do the same and leave the page alone. Every message carries an id
 * of ours, which the server keeps: when an answer gets lost, Loft can look the message up.
 * Measured on the live service on 27 December 2026 (notes and probes in
 * dev_local/connected_apps_spike).
 *
 * The key signs in as the user. It goes to Slack and nowhere else: not to main, not to a log.
 */

/** For the server to answer one question. */
const ASK_MS = 8_000;
const RETRY_MS = 1_000;
/** Kept back from the wait for an answer, to look the message up when none came. */
const LOOK_UP_MS = 2_000;
/** Times to not find a message before giving up. The server may still be busy saving it. */
const LOOKS = 3;
const OPEN_MS = 8_000;
const BACK_MS = 2_000;
/** To see whether an "@" calls somebody. It took Slack 0.14 s, but a miss could call a whole channel. */
const CALLS_MS = 1_000;
const MAX_PAGES = 10;
/** People to ask about at once. Slack answered for 66. */
const PEOPLE_AT_ONCE = 50;

const SIGNED_OUT: readonly unknown[] = ['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive'];
/** Slack says of the first two that the message may have gone all the same. */
const VAGUE: readonly unknown[] = ['internal_error', 'fatal_error', 'service_unavailable', 'request_timeout'];

interface Login { team: string; token: string; me: string }

interface Chat {
  id: string; name?: string; is_im?: boolean; is_mpim?: boolean; is_user_deleted?: boolean;
  is_archived?: boolean; is_member?: boolean;
  /** The other person, in a chat with one. */
  user?: string;
  /** Everybody, in a chat with a few people and no name of its own. */
  members?: string[];
}
interface Person { id: string; name?: string; real_name?: string; profile?: { display_name?: string } }

interface Answer {
  ok: boolean; error?: unknown; ts?: unknown;
  channel?: Chat; channels?: Chat[]; users?: Person[]; messages?: { client_msg_id?: unknown }[];
  response_metadata?: { next_cursor?: string };
}

// --- Chats --------------------------------------------------------------------------------

/** People go by the name they chose, their full name, or both. Either has to find them. */
function nameOf(person: Person): string {
  const full = person.real_name?.trim() ?? '';
  const chosen = person.profile?.display_name?.trim() || full || person.name || '';
  const covers = (a: string, b: string): boolean => { const have = words(a); return words(b).every((w) => have.includes(w)); };
  if (covers(chosen, full)) return chosen;
  return covers(full, chosen) ? full : `${chosen} (${full})`;
}

/** Null when Slack didn't say who is in it. */
function describe(chat: Chat, people: ReadonlyMap<string, Person>, me: string): ChatEntry | null {
  if (chat.is_im) {
    const person = people.get(chat.user ?? '');
    const title = person && nameOf(person);
    if (!title) return null;
    if (chat.user === me) return { key: chat.id, title: `${title} (you)`, type: 'person' };
    return { key: chat.id, title, type: 'person', ...(person.name && person.name !== title ? { detail: person.name } : {}) };
  }
  const others = chat.members?.filter((id) => id !== me) ?? [];
  const names = others.map((id) => { const person = people.get(id); return person ? nameOf(person) : ''; });
  const title = !chat.is_mpim ? chat.name ?? '' : names.includes('') ? '' : names.join(', ');
  return title ? { key: chat.id, title, type: 'group' } : null;
}

/** People first: a name also turns up in every chat with a few people that it is in. */
const rank = (chat: Chat): number => (chat.is_im ? 0 : chat.is_mpim ? 2 : 1);

// --- What is sent -------------------------------------------------------------------------

const LINK = /https?:\/\/[\p{L}\p{N}[][^\s<>]*/giu;

/** Without the full stop or bracket that belongs to the sentence around it. */
function trimLink(link: string): string {
  for (;;) {
    const last = link[link.length - 1];
    const opener = { ')': '(', ']': '[', '}': '{' }[last];
    if (opener ? link.includes(opener) : !/[.,:;!?'"*_~`]/.test(last)) return link;
    link = link.slice(0, -1);
  }
}

/** Words that stay words: no bold, no mentions, no pictures. Links have to be marked as links. */
function asBlocks(text: string): object[] {
  const elements: object[] = [];
  const say = (words: string): void => { if (words) elements.push({ type: 'text', text: words }); };
  let at = 0;
  for (const match of text.matchAll(LINK)) {
    const url = trimLink(match[0]);
    say(text.slice(at, match.index));
    elements.push({ type: 'link', url });
    at = match.index + url.length;
  }
  say(text.slice(at));
  return [{ type: 'rich_text', elements: [{ type: 'rich_text_section', elements }] }];
}

/** For the notification. Slack reads commands like <!here> in this one. */
const escaped = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// --- The message box ----------------------------------------------------------------------

/** Quill, the editor Slack uses, leaves itself on its own element. */
interface Quill { getContents(): { ops: Op[] }; setText(text: string, source: 'user'): void }
interface Op { insert?: string | { slackemoji?: { text?: string } }; attributes?: { slackmention?: { id?: unknown } } }

const quillOf = (box: Element): Quill | null =>
  (box.closest('[data-qa="message_input"]') as { __quill?: Quill } | null)?.__quill ?? null;

/** Stands for anything in the box that isn't text, so that it never passes for ours or for empty. */
const NOT_TEXT = '\uFFFC';

const editor: Editor = {
  read(box) {
    try {
      return quillOf(box)!.getContents().ops
        .map(({ insert }) => (typeof insert === 'string' ? insert : insert?.slackemoji?.text ?? NOT_TEXT))
        .join('').replace(/\n$/, '');
    } catch {
      return null;
    }
  },
  erase: (box) => { quillOf(box)?.setText('', 'user'); },
  // Not a paste: Slack reads those as Markdown, and *late* would turn slanted. The box is empty.
  insert: (box, text) => { quillOf(box)?.setText(text, 'user'); },
};

/** Slack makes straight quotes curly, as it does while the user types. The words stay the same. */
const straight = (text: string): string => text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');

/** Does the box say this? Slack swaps emoji for pictures of its own, called ":tada:" and the like. */
function says(box: Element, text: string): boolean {
  const graphemes = new Intl.Segmenter();
  const wanted = straight(`${text.replace(/\n$/, '')}\n`);
  let at = 0;
  for (const { insert } of quillOf(box)?.getContents().ops ?? []) {
    const name = typeof insert === 'string' ? straight(insert) : insert?.slackemoji?.text;
    if (!name) return false;
    if (wanted.startsWith(name, at)) {
      at += name.length;
      continue;
    }
    const swapped = typeof insert === 'string' ? undefined : graphemes.segment(wanted).containing(at)?.segment;
    if (!swapped || !/\p{Emoji}|\p{RI}/u.test(swapped)) return false;
    at += swapped.length;
  }
  return at === wanted.length;
}

/**
 * Would sending this notify people? In channels Slack makes "@here" and "@gail" call them, about
 * 0.1 s after they are in the box. A channel's name turns into a link, which bothers nobody.
 */
const callsPeople = (box: Element): boolean => (quillOf(box)?.getContents().ops ?? [])
  .some(({ attributes }) => attributes?.slackmention && !String(attributes.slackmention.id).startsWith('C'));

interface Fiber { memoizedProps?: unknown; child?: Fiber; sibling?: Fiber; stateNode?: { current?: Fiber } }
type Props = Record<string, unknown>;

/** The first component on the page, as it is now, with properties like these. */
function propsWhere(doc: Document, test: (props: Props) => boolean): Props | null {
  for (const el of doc.querySelectorAll('*')) {
    const root = reactProp(el, '__reactContainer') as Fiber | undefined;
    const todo = root ? [root.stateNode?.current ?? root] : [];
    while (todo.length) {
      const { memoizedProps: props, sibling, child } = todo.pop()!;
      if (props && typeof props === 'object' && test(props as Props)) return props as Props;
      if (sibling) todo.push(sibling);
      if (child) todo.push(child);
    }
  }
  return null;
}

// --- Opening a chat -----------------------------------------------------------------------

interface Store { getState(): { channels?: unknown; bootData?: unknown } | undefined; dispatch(action: unknown): unknown }
type Action = ((args: { channelId: string }) => unknown) & { meta?: { name?: unknown } };
interface Modules { c?: Record<string, { exports?: Record<string, unknown> } | undefined> }

/** The page has a store for every workspace and one for all. This is the one with the chats. */
function storeOf(doc: Document): Store | null {
  let store: Store | null = null;
  propsWhere(doc, ({ store: own }) => {
    if (typeof (own as Store | undefined)?.getState !== 'function') return false;
    const state = (own as Store).getState();
    if (state?.channels && state.bootData) store = own as Store;
    return store !== null;
  });
  return store;
}

/** What Slack's page is made of. Its loader hands that to every part it adds, so add an empty one. */
function modulesOf(win: Win): Modules | null {
  const parts = Object.getOwnPropertyNames(win).find((name) => /^(rspack|webpack)Chunk/.test(name));
  let modules: Modules | null = null;
  if (parts) (win as unknown as Record<string, unknown[]>)[parts].push([['loft'], {}, (found: Modules) => { modules = found; }]);
  return modules;
}

/** Slack's own way to open a chat from anywhere in its page. The name survives in a label. */
function openerIn(modules: Modules): Action | null {
  for (const module of Object.values(modules.c ?? {})) {
    const exports = module?.exports;
    if (!exports || typeof exports !== 'object') continue;
    for (const name of Object.keys(exports)) {
      try {
        const found = exports[name] as Action | undefined;
        if (typeof found === 'function' && found.meta?.name === 'navigateToChannel') return found;
      } catch { /* A part that is still loading. */ }
    }
  }
  return null;
}

// --- The page -----------------------------------------------------------------------------

export function slackPage(doc: Document, plainWindow: Window): MessagingPage {
  const win = plainWindow as Win;

  /** Kept, because Slack's loader takes our empty part only once. */
  let modules: Modules | null = null;
  const openerFor = (): ((key: string) => void) | null => {
    const store = storeOf(doc);
    if (store) modules ??= modulesOf(win);
    const action = modules && openerIn(modules);
    return store && action ? (key) => { store.dispatch(action({ channelId: key })); } : null;
  };

  const loginOf = (team: string | undefined): Login | null => {
    try {
      const login = JSON.parse(win.localStorage.getItem('localConfig_v2')!).teams[team!];
      return login.token && login.user_id ? { team: team!, token: login.token, me: login.user_id } : null;
    } catch {
      return null;
    }
  };

  const waitUntilReady = async (ctx: JobContext): Promise<Login> => {
    for (;;) {
      const { host, pathname } = win.location;
      const [, first, team] = pathname.split('/');
      if (host !== 'app.slack.com' || first !== 'client') throw new PageError('NotSignedIn', 'Slack is waiting for you to sign in.');
      const login = loginOf(team);
      if (login) return login;
      ctx.check();
      await ctx.sleep(POLL_MS);
    }
  };

  /** Null when no answer came by `until`. */
  const ask = async (
    login: Login, method: string, args: Record<string, string>, ctx: Pick<JobContext, 'sleep' | 'check'>, until: number,
  ): Promise<Answer | null> => {
    const body = new win.FormData();
    for (const [name, value] of Object.entries({ token: login.token, ...args })) body.append(name, value);
    const reply = await request(win, `/api/${method}?slack_route=${login.team}`, { method: 'POST', body, credentials: 'include' }, ctx, until);
    if (!reply) return null;
    const answer = reply.json as Answer | null;
    // Something between here and Slack answered instead, or Slack is in trouble.
    return typeof answer?.ok === 'boolean' ? answer : { ok: false, error: reply.status === 429 ? 'ratelimited' : 'internal_error' };
  };

  /** For questions that change nothing, so they can be asked again when the connection is down. */
  const read = async (login: Login, method: string, args: Record<string, string>, ctx: JobContext): Promise<Answer> => {
    const until = Date.now() + CONNECT_MS;
    for (;;) {
      const answer = win.navigator.onLine === false ? null
        : await ask(login, method, args, ctx, Math.min(until, Date.now() + ASK_MS));
      if (SIGNED_OUT.includes(answer?.error)) throw new PageError('NotSignedIn', 'Slack has signed you out.');
      if (answer) return answer;
      if (Date.now() >= until) throw notConnected('Slack');
      ctx.check();
      await ctx.sleep(RETRY_MS);
    }
  };

  /** The login to write in this chat with, if it can be written in. */
  const loginFor = async (key: string, ctx: JobContext): Promise<Login> => {
    // Before waiting for the page: a key Slack could never have will not turn up.
    if (!/^[CDG][A-Z0-9]{8,}$/.test(key)) throw new PageError('NotFound', 'That is not a Slack chat.');
    const login = await waitUntilReady(ctx);
    const { ok, error, channel } = await read(login, 'conversations.info', { channel: key }, ctx);
    if (error === 'channel_not_found') throw new PageError('NotFound', 'Slack has no chat with that key.');
    if (!ok || channel?.id !== key) throw new PageError('Failed', "Loft couldn't look that chat up in Slack.");
    if (channel.is_user_deleted) throw new PageError('Failed', "That person's Slack account is closed.");
    if (channel.is_archived) throw new PageError('Failed', 'That Slack channel is archived.');
    // Slack finds public channels for everybody. Only channels say whether the user is in them.
    if (channel.is_member === false) throw new PageError('Failed', "You aren't in that Slack channel.");
    return login;
  };

  /** Did the server save the message with this id? Null when it can't be asked. */
  const wasSaved = async (login: Login, key: string, id: string, ctx: Pick<JobContext, 'sleep' | 'check'>, until: number): Promise<boolean | null> => {
    const answer = await ask(login, 'conversations.history', { channel: key, limit: '50' }, ctx, until);
    return answer?.ok && Array.isArray(answer.messages) ? answer.messages.some((m) => m.client_msg_id === id) : null;
  };

  /**
   * The box, if it writes to the main part of this chat and not to one of its threads. The address
   * is no help: among the direct messages it ends in "dms", whoever is on show.
   */
  const boxFor = (key: string): HTMLElement | null => {
    const boxes = doc.querySelectorAll<HTMLElement>(`[data-qa="message_input"][data-view-context="Channel"][data-channel-id="${key}"] .ql-editor`);
    return boxes.length === 1 && quillOf(boxes[0]) ? boxes[0] : null;
  };

  /** Where the user is. Slack gives every place they go an id, for its back button. */
  const placeNow = (): unknown => (win.history.state as { id?: unknown } | null)?.id;

  /** While Loft is hidden, Slack stays on a chat for as long as its box has the caret. */
  const letGo = (): void => { (doc.activeElement as HTMLElement | null)?.blur(); };

  const waitFor = async <T>(find: () => T | null, limit: number, orElse: string, ctx: JobContext): Promise<T> => {
    for (let waited = 0; ; waited += POLL_MS) {
      const found = find();
      if (found) return found;
      if (waited >= limit) throw new PageError('Failed', orElse);
      ctx.check();
      await ctx.sleep(POLL_MS);
    }
  };

  return {
    sendTouchesPage: false,

    async list(ctx) {
      const login = await waitUntilReady(ctx);
      const chats = new Map<string, Chat>();
      let cursor: string | undefined = '';
      for (let page = 0; page < MAX_PAGES && cursor !== undefined; page++) {
        const answer = await read(login, 'users.conversations', {
          types: 'public_channel,private_channel,mpim,im', exclude_archived: 'true', limit: '200', ...(cursor ? { cursor } : {}),
        }, ctx);
        if (!answer.ok || !Array.isArray(answer.channels)) throw new PageError('Failed', "Slack didn't return its list of chats.");
        for (const chat of answer.channels) if (!chat.is_user_deleted) chats.set(chat.id, chat);
        cursor = answer.response_metadata?.next_cursor || undefined;
      }

      const wanted = [...new Set([...chats.values()].flatMap((c) => (c.is_im ? c.user ?? [] : c.is_mpim ? c.members ?? [] : [])))];
      const people = new Map<string, Person>();
      for (let at = 0; at < wanted.length; at += PEOPLE_AT_ONCE) {
        const answer = await read(login, 'users.info', { users: wanted.slice(at, at + PEOPLE_AT_ONCE).join(',') }, ctx);
        if (!answer.ok || !Array.isArray(answer.users)) throw new PageError('Failed', "Slack didn't say who your chats are with.");
        for (const person of answer.users) people.set(person.id, person);
      }

      const entries = [...chats.values()].sort((a, b) => rank(a) - rank(b)).map((chat) => describe(chat, people, login.me));
      const known = entries.filter((entry) => entry !== null);
      return { chats: known, complete: cursor === undefined && known.length === entries.length } satisfies ChatList;
    },

    async compose(key, text, ctx) {
      // Fine to send, but in the box Slack would run it once the user presses send.
      if (text.startsWith('/')) throw new PageError('UnsafeText', 'Slack would take that for a command.');
      await loginFor(key, ctx);
      const open = await waitFor(openerFor, CONNECT_MS, "Loft couldn't open chats in Slack.", ctx);
      // Menus count as windows too, but there is nothing in them to lose.
      if (doc.querySelector('.ReactModal__Overlay:not(.c-popover)')) throw new PageError('Busy', 'There is a window open in Slack.');
      const cameFrom = placeNow();
      let box = boxFor(key);
      try {
        if (!box) {
          // Leaving would throw the changes away.
          if (doc.querySelector('[data-qa="message_editor"]')) throw new PageError('Busy', 'A message is being edited in another Slack chat.');
          letGo();
          open(key);
          box = await waitFor(() => boxFor(key), OPEN_MS, 'The chat opened without a message box Loft could use.', ctx);
        }
        await ctx.sleep(DRAFT_SETTLE_MS);
        ctx.check();
        const state = propsWhere(doc, (p) => typeof p.hasNothingToSend === 'boolean' && p.channelId === key && p.viewContext === 'Channel');
        const before = editor.read(box);
        if (!state || before === null) throw new PageError('Failed', "Loft couldn't read the message box.");
        // Files and quotes wait beside the box, not in it.
        if (before !== '' || !state.hasNothingToSend) throw new PageError('DraftInTheWay', 'There is already something unsent in that chat.');
        if (boxFor(key) !== box) throw new PageError('Failed', 'Slack switched to another chat.');

        editor.insert!(box, text, win);
        /** Ours as it now reads, which is what has to go again if this fails. */
        let put = text;
        try {
          // Slack swaps emoji and quotes a moment after they are in.
          const settle = text.includes('@') ? CALLS_MS : DRAFT_SETTLE_MS;
          for (let waited = 0; waited < settle; waited += POLL_MS) {
            await ctx.sleep(POLL_MS);
            ctx.check();
            if (says(box, text)) put = editor.read(box) ?? put;
          }
          if (callsPeople(box)) throw new PageError('UnsafeText', 'Slack would notify people with that.');
          if (!says(box, text)) throw new PageError('Failed', 'Slack changed the text.');
          if (boxFor(key) !== box) throw new PageError('Failed', 'Slack switched to another chat.');
        } catch (err) {
          await takeBack(box, put, editor, win, ctx.sleep);
          throw err;
        }
        caretToEnd(box, win);
      } catch (err) {
        // The user is about to be shown what is in the way, so stay on it.
        if (!(err instanceof PageError && err.code === 'DraftInTheWay')) {
          ctx.afterwards(async (tidy) => {
            tidy.check();
            const left = boxFor(key);
            if (placeNow() === cameFrom || !left || editor.read(left) !== '') return;
            letGo();
            win.history.back();
            // Until it has really gone, or the next job would take what is still on show for open.
            for (let waited = 0; boxFor(key) && waited < BACK_MS; waited += POLL_MS) await tidy.sleep(POLL_MS);
          });
        }
        throw err;
      }
    },

    async send(key, text, ctx) {
      const login = await loginFor(key, ctx);
      await ctx.clearToSend();
      lastCheck('Slack', () => win.navigator.onLine !== false, ctx);

      const id = win.crypto.randomUUID();
      const patient = { sleep: ctx.sleep, check: () => {} };
      // The only place anything is ever sent.
      const answer = await ask(login, 'chat.postMessage', {
        channel: key, client_msg_id: id, text: escaped(text), blocks: JSON.stringify(asBlocks(text)),
      }, patient, Date.now() + ctx.timeLeft() - LOOK_UP_MS);
      if (answer?.ok && typeof answer.ts === 'string') return;
      if (SIGNED_OUT.includes(answer?.error)) throw new PageError('NotSignedIn', 'Slack has signed you out.');
      console.error('Loft messaging: Slack did not take the message:', answer ? answer.error ?? 'no number' : 'no answer');
      if (typeof answer?.error === 'string' && !VAGUE.includes(answer.error)) throw new PageError('Failed', "Slack's server refused the message.");

      for (let looks = 0; ctx.timeLeft() > 0;) {
        const saved = await wasSaved(login, key, id, patient, Date.now() + Math.min(ASK_MS, ctx.timeLeft()));
        if (saved) return;
        if (saved === false && ++looks === LOOKS) break;
        await ctx.sleep(Math.max(0, Math.min(RETRY_MS, ctx.timeLeft())));
      }
      throw new PageError('Unconfirmed', 'Slack lost touch with its server while sending.');
    },
  };
}
