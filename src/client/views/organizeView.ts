import { element } from '../ui/dom.js';
import { formatDate, formatSize } from '../ui/format.js';
import type { Column, Item } from './types.js';
import { View } from './view.js';

interface OrganizeItem extends Item {
  folder: string;
  isExisting: boolean;
  count: number;
}

export class OrganizeView extends View<OrganizeItem> {
  readonly name = 'organize';
  readonly title = 'シリーズの整理';
  readonly description = '保存先の直下にあるシリーズ物の録画と付属ファイル(.err と .program.txt)をフォルダーに移動してデータベースのパスを更新します。フォルダー内の録画は対象外です。';
  readonly runLabel = 'フォルダーに移動';
  override readonly recommendation = '番組名の先頭が既存フォルダー名と一致するか話数付きの同じアニメやドラマが2件以上';
  override readonly canCreateThumbnail = false;
  protected readonly details: Column<OrganizeItem>[] = [
    { label: '保存先', cell: (item) => item.parent },
    { label: '移動先フォルダー', cell: (item) => this.folderCell(item) },
    { label: 'フォルダーの状態', cell: (item) => this.folderState(item) },
    { label: '移動件数', isNumeric: true, cell: (item) => `${item.count}件` },
    { label: '放送日時', cell: (item) => formatDate(item.startAt) },
    { label: 'サイズ', isNumeric: true, cell: (item) => formatSize(item.size) },
  ];

  private folderState(item: OrganizeItem): string {
    if (item.isExisting) {
      return '既存';
    }
    return '新規作成';
  }

  /** 移動先の入力欄(同じ移動先の録画に一括で反映) */
  private folderCell(item: OrganizeItem): Node | string {
    const input = element('input', { className: 'folder', value: item.folder, ariaLabel: `${item.title}の移動先フォルダー` });
    input.addEventListener('change', () => {
      const { folder, parent } = item;
      const isExisting = this.items.some((other) => (
        other.parent === parent && other.folder === input.value && other.isExisting
      ));
      for (const other of this.items) {
        if (other.parent === parent && other.folder === folder) {
          this.edit(other, { folder: input.value, isExisting });
        }
      }
      this.onChange();
    });
    return input;
  }

  toRequest({ key, folder }: OrganizeItem): object {
    return { key, folder };
  }

  async confirmText(count: number): Promise<string> {
    const folders = new Set(this.selectedItems.map((item) => `${item.parent}/${item.folder}`));
    return `${count}件の録画ファイルを${folders.size}個のフォルダーに移動します。移動中の録画の再生は中断される可能性があります。`;
  }
}
