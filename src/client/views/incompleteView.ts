import { formatDate, formatDuration, formatPercent, formatSize } from '../ui/format.js';
import { describeSize, emphasize, UNKNOWN, withNotes } from './cells.js';
import type { Column, Item, Judgement } from './types.js';
import { View } from './view.js';

interface IncompleteItem extends Item {
  program: { startAt: number; endAt: number };
  source: 'TS' | 'DB';
  coverage: number | null;
  missingHead: number | null;
  missingTail: number | null;
  expectedSize: number | null;
  isShort: boolean;
  isSmall: boolean;
  completeCopy: string | null;
  isProtected: boolean;
}

export class IncompleteView extends View<IncompleteItem> {
  readonly name = 'incomplete';
  readonly title = '欠けている録画';
  readonly description = '録画時間と容量の比較により欠けている録画を検索します。削除を実行すると録画ファイルも削除されます。';
  readonly runLabel = '録画を完全に削除';
  override readonly recommendation = '同じ番組の完全な録画が別に存在するかファイルが空';
  override readonly canCreateThumbnail = false;
  protected readonly details: Column<IncompleteItem>[] = [
    { label: '放送日時', cell: ({ program }) => formatDate(program.startAt) },
    {
      label: '番組の長さ',
      isNumeric: true,
      cell: ({ program, source }) => withNotes(formatDuration(program.endAt - program.startAt), [`${source}の番組情報`]),
    },
    {
      label: '録画済みの割合',
      isNumeric: true,
      cell: ({ coverage, isShort }) => {
        if (coverage === null) {
          return emphasize(UNKNOWN, true);
        }
        return emphasize(formatPercent(coverage), isShort);
      },
    },
    { label: '開始側の不足', isNumeric: true, cell: ({ missingHead }) => this.missingText(missingHead) },
    { label: '終了側の不足', isNumeric: true, cell: ({ missingTail }) => this.missingText(missingTail) },
    { label: '容量', isNumeric: true, cell: ({ size, isSmall }) => emphasize(formatSize(size), isSmall || size === 0) },
    { label: '完全な録画の目安', isNumeric: true, cell: ({ expectedSize }) => describeSize(expectedSize) },
    { label: '別の完全な録画', cell: ({ completeCopy }) => completeCopy ?? 'なし' },
  ];

  override isSelectable(item: IncompleteItem): boolean {
    return !item.isProtected;
  }

  protected override judge(item: IncompleteItem): Judgement {
    const reasons: string[] = [];
    if (item.size === 0) {
      reasons.push('ファイルが空');
    } else if (item.coverage === null) {
      reasons.push('長さの読み取り不可');
    } else if (item.isShort) {
      reasons.push('録画時間の不足');
    }
    if (item.isSmall) {
      reasons.push('容量不足');
    }
    if (item.isProtected) {
      return { text: '保護中', tone: 'neutral', reasons };
    }
    return { ...super.judge(item), reasons };
  }

  private missingText(time: number | null): string {
    if (time === null) {
      return UNKNOWN;
    }
    return formatDuration(time);
  }

  toRequest({ key }: IncompleteItem): object {
    return { key };
  }

  async confirmText(count: number): Promise<string> {
    const text = `${count}件の録画ファイルをEPGStationから完全に削除します。削除したファイルは復元できません。`;
    const warned = this.selectedItems.filter((item) => !item.isRecommended).length;
    if (warned === 0) {
      return text;
    }
    return `${text}\n\n注意: 完全な録画が別に存在しない録画を${warned}件含みます。`;
  }
}
