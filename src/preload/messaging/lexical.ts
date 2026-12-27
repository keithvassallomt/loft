import type { Editor } from './box';

/** The message box of WhatsApp and Messenger, which are built on the same editor (Lexical). */

interface LexicalNode { __type?: string; __text?: unknown; __first?: unknown; __next?: unknown; __children?: unknown }
interface LexicalBox { __lexicalEditor?: { getEditorState(): { _nodeMap: Map<string, LexicalNode> } } }

/**
 * What the box holds, exactly. Read from the editor's own state, because `innerText` adds line
 * breaks of its own to a message of several lines. Null when it can't be read, which callers
 * treat as "don't touch it".
 */
export function readLexical(box: Element): string | null {
  const map = (box as unknown as LexicalBox).__lexicalEditor?.getEditorState()?._nodeMap;
  if (!map) return null;
  const text = (key: unknown): string => {
    const node = typeof key === 'string' ? map.get(key) : undefined;
    if (!node) return '';
    if (typeof node.__text === 'string') return node.__text;
    if (node.__type === 'linebreak') return '\n';
    return childKeys(node).map(text).join(node.__type === 'root' ? '\n' : '');
  };
  const childKeys = (node: LexicalNode): unknown[] => {
    if (Array.isArray(node.__children)) return node.__children;
    const keys: unknown[] = [];
    for (let k = node.__first; typeof k === 'string'; k = map.get(k)?.__next) keys.push(k);
    return keys;
  };
  return map.has('root') ? text('root') : null;
}

export const lexicalEditor: Editor = {
  read: readLexical,
  /** `execCommand('delete')` returns true here, and then the editor undoes it. */
  erase: (box, win) => {
    box.dispatchEvent(new win.InputEvent('beforeinput', {
      inputType: 'deleteContentBackward', bubbles: true, cancelable: true, composed: true,
    }));
  },
};

/** These services trim a message as it goes, so only the words can be compared. */
export const sameWords = (a: unknown, b: string): boolean =>
  typeof a === 'string' && a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
