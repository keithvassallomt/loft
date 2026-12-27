import { elementPage } from './element';
import { messengerPage } from './messenger';
import type { MessagingPage } from './page';
import { slackPage } from './slack';
import { talkPage } from './talk';
import { telegramPage } from './telegram';
import { whatsappPage } from './whatsapp';

/**
 * The kinds Loft knows how to find chats and write in, by KIND. What a paired app is told it can
 * do is decided in src/main/messaging.ts; this is only where the code for it lives.
 */
export const MESSAGING_PAGES: Readonly<
  Record<string, ((doc: Document, win: Window) => MessagingPage) | undefined>
> = {
  whatsapp: whatsappPage, element: elementPage, messenger: messengerPage, telegram: telegramPage, talk: talkPage,
  slack: slackPage,
};
