import { request } from '../api/api.js';
import { formatDate, formatPercent, formatSize } from '../ui/format.js';
import { emphasize, folderOf } from './cells.js';
import type { Column, Item, Judgement } from './types.js';
import { View } from './view.js';

interface DescrambleItem extends Item {
  scramblingCount: number | null;
  sampleRatio: number;
  isScrambled: boolean;
}

export class DescrambleView extends View<DescrambleItem> {
  readonly name = 'descramble';
  readonly title = 'スクランブル解除';
  readonly description = 'スクランブルが残った録画を解除します。検証に合格した場合のみ元のファイルへの上書きとデータベースの更新を行います。';
  readonly runLabel = '解除して上書き';
  protected readonly details: Column<DescrambleItem>[] = [
    { label: 'フォルダー', cell: folderOf },
    { label: '放送日時', cell: (item) => formatDate(item.startAt) },
    { label: 'サイズ', isNumeric: true, cell: (item) => formatSize(item.size) },
    { label: 'DBのスクランブル数', isNumeric: true, cell: (item) => item.scramblingCount?.toLocaleString() ?? '記録なし' },
    {
      label: '実際のスクランブル率',
      isNumeric: true,
      cell: (item) => emphasize(formatPercent(item.sampleRatio), item.isScrambled),
    },
  ];

  protected override judge(item: DescrambleItem): Judgement {
    if (item.isScrambled) {
      return { text: '要解除', tone: 'caution', reasons: [] };
    }
    return { text: '解除済み', tone: 'neutral', reasons: ['DBのみ未更新の可能性'] };
  }

  toRequest({ key }: DescrambleItem): object {
    return { key };
  }

  async confirmText(count: number): Promise<string> {
    const text = `${count}件のスクランブルを解除して元のファイルに上書きします。上書きしたファイルは復元できません。`;
    const { usingCount } = await request<{ usingCount: number | null }>('tuners');
    if (usingCount === null) {
      return `${text}\n\nMirakurunへの接続に失敗したためチューナーの使用状況は不明です。録画中の実行は避けてください。`;
    }
    if (usingCount > 0) {
      return `${text}\n\nチューナーを${usingCount}台使用中です。カードリーダーの競合により録画や視聴に影響する可能性があります。`;
    }
    return text;
  }
}
