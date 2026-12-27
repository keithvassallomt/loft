import type { JobContext } from './page';

/** Writing in a message box from code, the same way for every kind that has to type. */
export type Win = Window & typeof globalThis;

export const POLL_MS = 50;
/** For the editor to take in a paste, or a clear. Both took under 50 ms in the trials. */
export const EDIT_MS = 1_500;
/** For the page to put back a draft it saved, once the box is there. */
export const DRAFT_SETTLE_MS = 200;
/** The editor reads the selection from the browser a moment after it changes. */
const SELECTION_MS = 40;

/** What differs between one page's editor and another's. */
export interface Editor {
  /** What the box holds, exactly, or null when it can't be read ("don't touch it"). */
  read(box: Element): string | null;
  /** Delete what is selected. */
  erase(box: HTMLElement, win: Win): void;
  /** Add text at the end, for an editor that would change what is pasted. */
  insert?(box: HTMLElement, text: string, win: Win): void;
}

type Sleep = JobContext['sleep'];

/** Put the caret after whatever the box holds. */
export function caretToEnd(box: HTMLElement, win: Win): void {
  box.focus();
  const range = win.document.createRange();
  range.selectNodeContents(box);
  range.collapse(false);
  const selection = win.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** Paste, because it carries line breaks and opens none of the pickers that typing would. */
export function paste(box: HTMLElement, text: string, win: Win): void {
  caretToEnd(box, win);
  const data = new win.DataTransfer();
  data.setData('text/plain', text);
  box.dispatchEvent(new win.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
}

/** Resolves true once the box reads as `text`, or false when it never does. */
export async function settles(box: HTMLElement, text: string, editor: Editor, sleep: Sleep): Promise<boolean> {
  for (let waited = 0; waited < EDIT_MS; waited += POLL_MS) {
    if (editor.read(box) === text) return true;
    await sleep(POLL_MS);
  }
  return editor.read(box) === text;
}

async function clear(box: HTMLElement, editor: Editor, win: Win, sleep: Sleep): Promise<boolean> {
  box.focus();
  win.document.execCommand('selectAll');
  win.document.dispatchEvent(new win.Event('selectionchange'));
  await sleep(SELECTION_MS);
  editor.erase(box, win);
  return settles(box, '', editor, sleep);
}

/**
 * Take back the text we put in, and leave anything the user added since.
 *
 * Never gives up early on account of the time limit: every error but `Unconfirmed` promises
 * that nothing of ours is left in the box.
 */
export async function takeBack(box: HTMLElement, text: string, editor: Editor, win: Win, sleep: Sleep): Promise<void> {
  const now = editor.read(box);
  if (now === null || now === '') return;
  const theirs = now.includes(text) ? now.replace(text, () => '') : '';
  if (!(await clear(box, editor, win, sleep))) {
    console.error('Loft messaging: could not empty the message box');
    return;
  }
  if (theirs) (editor.insert ?? paste)(box, theirs, win);
}
