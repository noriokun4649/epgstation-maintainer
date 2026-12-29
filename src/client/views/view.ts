import { request } from '../api/api.js';
import { element } from '../ui/dom.js';
import { toSearchText } from '../ui/format.js';
import { splitPath, tag, withNotes } from './cells.js';
import type { Column, Item, Judgement } from './types.js';

export const PAGE_SIZE = 100;

type ItemList<ViewItem> = { items: ViewItem[]; summary: Record<string, number> | null };

/** 1機能分の画面の状態と表示内容 */
export abstract class View<ViewItem extends Item = Item> {
  abstract readonly name: string;
  abstract readonly title: string;
  abstract readonly description: string;
  abstract readonly runLabel: string;
  protected abstract readonly details: Column<ViewItem>[];
  /** 推奨の条件(推奨のない機能では空) */
  readonly recommendation: string = '';
  readonly canCreateThumbnail: boolean = true;
  items: ViewItem[] = [];
  summary: Record<string, number> | null = null;
  selected = new Set<number>();
  filter = '';
  limit = PAGE_SIZE;
  /** 一覧の再描画 */
  onChange: () => void = () => undefined;
  private edits = new Map<number, Partial<ViewItem>>();

  abstract toRequest(item: ViewItem): object;
  abstract confirmText(count: number): Promise<string>;

  protected judge(item: ViewItem): Judgement {
    const reasons = item.warnings ?? [];
    if (item.isRecommended) {
      return { text: '推奨', tone: 'good', reasons };
    }
    return { text: '要確認', tone: 'caution', reasons };
  }

  get columns(): Column<ViewItem>[] {
    return [
      { label: '判定', cell: (item) => this.judgementCell(item) },
      {
        label: '番組',
        cell: (item) => withNotes(
          element('label', { htmlFor: `item-${item.key}`, className: 'program', textContent: item.title }),
          [splitPath(item.path).name],
        ),
      },
      ...this.details,
    ];
  }

  private judgementCell(item: ViewItem): HTMLElement {
    const { text, tone, reasons } = this.judge(item);
    const cell = withNotes(tag(text, tone), reasons);
    if (item.state === 'error') {
      cell.append(element('span', { className: 'note is-problem', textContent: `失敗: ${item.message}` }));
    }
    return cell;
  }

  isSelectable(_item: ViewItem): boolean {
    return true;
  }

  get isRunnable(): boolean {
    return this.selected.size > 0;
  }

  /** 「すべて選択」の対象 */
  isBulkSelectable(item: ViewItem): boolean {
    return this.isSelectable(item);
  }

  /** 番組情報の再解析が必要な項目の選択の有無 */
  get needsAnalysis(): boolean {
    return false;
  }

  get selectedItems(): ViewItem[] {
    return this.items.filter((item) => this.selected.has(item.key));
  }

  get filteredItems(): ViewItem[] {
    const words = toSearchText(this.filter).split(/\s+/).filter((word) => word !== '');
    return this.items.filter((item) => {
      const text = toSearchText(`${item.title} ${item.path}`);
      return words.every((word) => text.includes(word));
    });
  }

  select(items: ViewItem[]): void {
    this.selected = new Set(items.filter((item) => this.isSelectable(item)).map((item) => item.key));
  }

  /** 画面での修正(失敗後の再読み込みでも維持) */
  edit(item: ViewItem, change: Partial<ViewItem>): void {
    this.edits.set(item.key, { ...this.edits.get(item.key), ...change });
    Object.assign(item, change);
  }

  resetEdits(): void {
    this.edits.clear();
  }

  async load(): Promise<void> {
    const result = await request<ItemList<ViewItem>>(this.name);
    this.items = result.items.map((item) => ({ ...item, ...this.edits.get(item.key) }));
    this.summary = result.summary;
    this.select(this.selectedItems);
  }
}
