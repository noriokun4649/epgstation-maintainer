import { element, icon } from '../ui/dom.js';
import { formatSize } from '../ui/format.js';
import type { Judgement, RegisteredFile } from './types.js';

export const UNKNOWN = '不明';

export function tag(text: string, tone: Judgement['tone']): HTMLElement {
  const node = element('span', { className: `tag is-${tone}` }, text);
  if (tone === 'good') {
    node.prepend(icon('check_circle'));
  } else if (tone === 'caution') {
    node.prepend(icon('error'));
  }
  return node;
}

export function withNotes(main: Node | string, notes: string[]): HTMLElement {
  return element('div', {}, main, ...notes.map((note) => element('span', { className: 'note', textContent: note })));
}

/** 比較で問題のある値の強調 */
export function emphasize(text: string, isProblem: boolean): HTMLElement {
  const node = element('span', { textContent: text });
  node.classList.toggle('is-problem', isProblem);
  return node;
}

export function describeRegistered({ videoId }: RegisteredFile): string {
  return `同名ファイルは別の録画(ID ${videoId})に登録済み`;
}

export function describeSize(size: number | null): string {
  if (size === null) {
    return UNKNOWN;
  }
  return formatSize(size);
}

export function splitPath(path: string): { folder: string; name: string } {
  const index = path.lastIndexOf('/');
  return { folder: path.slice(0, Math.max(index, 0)) || '(直下)', name: path.slice(index + 1) };
}

export function folderOf({ parent, path }: { parent: string; path: string }): string {
  return `${parent} / ${splitPath(path).folder}`;
}
