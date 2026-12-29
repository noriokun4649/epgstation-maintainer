import { formatDate, formatSize } from '../ui/format.js';
import { describeRegistered, folderOf } from './cells.js';
import type { Column, Item, Judgement, RegisteredFile } from './types.js';
import { View } from './view.js';

interface UnregisterItem extends Item {
  registered: RegisteredFile | null;
  isProtected: boolean;
}

export class UnregisterView extends View<UnregisterItem> {
  readonly name = 'unregister';
  readonly title = 'DBから削除';
  readonly description = 'ファイルが存在しない録画をEPGStationのデータベースから削除します。録画ファイルへの変更はありません。';
  readonly runLabel = 'DBから削除';
  override readonly recommendation = '移動先の候補と保護設定がいずれもない';
  override readonly canCreateThumbnail = false;
  protected readonly details: Column<UnregisterItem>[] = [
    { label: '登録フォルダー', cell: folderOf },
    { label: '放送日時', cell: (item) => formatDate(item.startAt) },
    { label: '登録サイズ', isNumeric: true, cell: (item) => formatSize(item.size) },
  ];

  override isSelectable(item: UnregisterItem): boolean {
    return !item.isProtected;
  }

  protected override judge(item: UnregisterItem): Judgement {
    if (item.isProtected) {
      return { text: '保護中', tone: 'neutral', reasons: item.warnings ?? [] };
    }
    const judgement = super.judge(item);
    if (item.registered !== null) {
      return { ...judgement, reasons: [...judgement.reasons, describeRegistered(item.registered)] };
    }
    return judgement;
  }

  toRequest({ key }: UnregisterItem): object {
    return { key };
  }

  async confirmText(count: number): Promise<string> {
    const text = `${count}件をデータベースから削除します。番組情報も削除されるためEPGStationの録画一覧には表示されません。`;
    const warned = this.selectedItems.filter((item) => !item.isRecommended).length;
    if (warned === 0) {
      return text;
    }
    return `${text}\n\n注意: 移動先の候補があるなど確認が必要な録画を${warned}件含みます。`;
  }
}
