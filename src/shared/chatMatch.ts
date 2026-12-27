import type { ChatEntry } from './messagingWire';

export const MAX_MATCHES = 10;

/** Letters that are a base letter to the ear but don't come apart into one plus an accent. */
const PLAIN: Readonly<Record<string, string>> = {
  ħ: 'h', ł: 'l', ø: 'o', đ: 'd', ð: 'd', ı: 'i', ß: 'ss', æ: 'ae', œ: 'oe', þ: 'th',
};

/**
 * The words of a title or a query: runs of letters and digits in any script, without case or
 * accents. Apostrophes go first, so "O'Brien" is the one word "obrien", while "Jean-Luc" is two.
 *
 * Only Latin, Greek, Cyrillic and Arabic accents are dropped, not every combining mark: in
 * Hindi and many other scripts the marks are the vowels, and two different names would look
 * the same without them.
 */
export function words(text: string): string[] {
  return text
    .replace(/['\u2018\u2019\u02BC\uFF07]|\p{Cf}/gu, '')
    .toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036F\u064B-\u065F]/g, '')
    .replace(/[ħłøđðıßæœþ]/g, (c) => PLAIN[c])
    .match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];
}

/**
 * Chats where every word of the query starts some word of the title: exact titles first, then
 * chat-list order. `truncated` says there were more than fit.
 *
 * A query with no words in it (only an emoji, say) matches nothing rather than everything.
 */
export function matchChats(
  chats: readonly ChatEntry[], query: string, max: number = MAX_MATCHES,
): { matches: ChatEntry[]; truncated: boolean } {
  const wanted = words(query);
  if (wanted.length === 0) return { matches: [], truncated: false };
  const whole = wanted.join(' ');
  const exact: ChatEntry[] = [];
  const rest: ChatEntry[] = [];
  for (const chat of chats) {
    const have = words(chat.title);
    if (!wanted.every((w) => have.some((h) => h.startsWith(w)))) continue;
    (have.join(' ') === whole ? exact : rest).push(chat);
  }
  const all = [...exact, ...rest];
  return { matches: all.slice(0, max), truncated: all.length > max };
}

/**
 * Drop every `detail` that doesn't help: one whose title is unique among the matches, or that
 * two chats of the same title share. What is left is safe for a caller to read out as the
 * difference between them.
 */
export function usefulDetails(matches: readonly ChatEntry[]): ChatEntry[] {
  const titleOf = (c: ChatEntry): string => words(c.title).join(' ');
  return matches.map((chat) => {
    const { detail, ...bare } = chat;
    if (detail === undefined) return bare;
    const twins = matches.filter((o) => o !== chat && titleOf(o) === titleOf(chat));
    return twins.length > 0 && twins.every((o) => o.detail !== detail) ? { ...bare, detail } : bare;
  });
}
