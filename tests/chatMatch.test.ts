import { describe, it, expect } from 'vitest';
import { matchChats, usefulDetails, words } from '../src/shared/chatMatch';
import type { ChatEntry } from '../src/shared/messagingWire';

const chats = (...titles: string[]): ChatEntry[] =>
  titles.map((title, i) => ({ key: `k${i}`, title, type: 'person' }));
const titles = (list: ChatEntry[], query: string): string[] =>
  matchChats(list, query).matches.map((m) => m.title);

describe('words', () => {
  it('ignores case, accents and apostrophes, and splits on everything else', () => {
    expect(words("O'Brien O’Brien")).toEqual(['obrien', 'obrien']);
    expect(words('Jean-Luc (work)')).toEqual(['jean', 'luc', 'work']);
    expect(words('ŻEJTUN Għaqda Ħal Łódź')).toEqual(['zejtun', 'ghaqda', 'hal', 'lodz']);
    expect(words('İpek')).toEqual(['ipek']);
    expect(words('🎉🎉')).toEqual([]);
  });

  it('keeps the vowels of scripts that write them as marks', () => {
    expect(words('राम')).not.toEqual(words('रमा'));
    expect(words('हिन्दी समूह')).toHaveLength(2);
  });
});

describe('matchChats', () => {
  it('needs every word of the query to start a word of the title', () => {
    const list = chats('Gail Borg', 'Abigail');
    expect(titles(list, 'gail')).toEqual(['Gail Borg']);
    expect(titles(list, 'gail b')).toEqual(['Gail Borg']);
    expect(titles(list, 'borg GAIL')).toEqual(['Gail Borg']);
    expect(titles(list, 'ail')).toEqual([]);
    expect(titles(list, 'gail x')).toEqual([]);
  });

  it('puts whole-title matches first and keeps chat-list order otherwise', () => {
    expect(titles(chats('Gail Work', 'Gail', 'Gail Borg'), 'gail')).toEqual(['Gail', 'Gail Work', 'Gail Borg']);
  });

  it('stops at ten and says there were more', () => {
    const many = matchChats(chats(...Array.from({ length: 11 }, (_, i) => `Gail ${i}`)), 'gail');
    expect(many.matches).toHaveLength(10);
    expect(many.truncated).toBe(true);
    expect(matchChats(chats('Gail'), 'gail').truncated).toBe(false);
  });

  it('matches nothing, not everything, when the query has no words', () => {
    expect(titles(chats('Gail'), '')).toEqual([]);
    expect(titles(chats('Gail'), '🎉')).toEqual([]);
  });
});

describe('usefulDetails', () => {
  const chat = (key: string, title: string, detail?: string): ChatEntry =>
    ({ key, title, type: 'person', ...(detail ? { detail } : {}) });

  it('keeps a detail only where it tells two same-named chats apart', () => {
    const out = usefulDetails([
      chat('a', 'Gail Borg', 'number ending 1111'), chat('b', 'gail  borg', 'number ending 2222'),
      chat('c', 'Gail', 'number ending 3333'),
    ]);
    expect(out.map((c) => c.detail)).toEqual(['number ending 1111', 'number ending 2222', undefined]);
  });

  it('drops one that two of them share', () => {
    const out = usefulDetails([chat('a', 'Team', '8 members'), chat('b', 'Team', '8 members')]);
    expect(out.map((c) => c.detail)).toEqual([undefined, undefined]);
  });
});
