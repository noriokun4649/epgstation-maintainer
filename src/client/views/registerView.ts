import { request, type Channel } from '../api/api.js';
import { iconButton } from '../ui/dom.js';
import { formatDate, formatPercent, formatSize } from '../ui/format.js';
import { describeSize, emphasize, folderOf, UNKNOWN } from './cells.js';
import type { Column, Item, Judgement } from './types.js';
import { View } from './view.js';

export interface RegisterItem extends Item {
  endAt: number | null;
  channelId: number | null;
  coverage: number | null;
  expectedSize: number | null;
  isIncomplete: boolean;
}

export class RegisterView extends View<RegisterItem> {
  readonly name = 'register';
  readonly title = '新規登録';
  readonly description = 'EPGStationに未登録のTSファイルを検索して番組情報を自動で解析します。欠けの疑いがある録画は「すべて選択」の対象外です。';
  readonly runLabel = '登録';
  override readonly recommendation = '番組情報の解析に成功し欠けと重複の疑いがない';
  channels: Channel[] = [];
  onEdit: (item: RegisterItem) => void = () => undefined;
  protected readonly details: Column<RegisterItem>[] = [
    { label: 'フォルダー', cell: folderOf },
    { label: 'チャンネル', cell: (item) => this.channelCell(item) },
    { label: '開始', cell: (item) => formatDate(item.startAt) },
    { label: '終了', cell: (item) => formatDate(item.endAt) },
    { label: '録画済みの割合', isNumeric: true, cell: (item) => this.coverageCell(item) },
    { label: '容量', isNumeric: true, cell: (item) => emphasize(formatSize(item.size), this.hasWarning(item, '容量不足')) },
    { label: '完全な録画の目安', isNumeric: true, cell: (item) => describeSize(item.expectedSize) },
    { label: '編集', cell: (item) => this.editCell(item) },
  ];

  override get isRunnable(): boolean {
    return super.isRunnable && this.selectedItems.every((item) => item.state !== 'new');
  }

  override isBulkSelectable(item: RegisterItem): boolean {
    return super.isBulkSelectable(item) && !item.isIncomplete;
  }

  private hasWarning(item: RegisterItem, warning: string): boolean {
    return item.warnings?.includes(warning) ?? false;
  }

  private coverageCell(item: RegisterItem): Node | string {
    if (item.coverage === null) {
      return UNKNOWN;
    }
    return emphasize(formatPercent(item.coverage), this.hasWarning(item, '録画時間の不足'));
  }

  override get needsAnalysis(): boolean {
    return this.selectedItems.some((item) => item.state === 'new' || item.state === 'error');
  }

  protected override judge(item: RegisterItem): Judgement {
    if (item.state === 'new') {
      return { text: '未解析', tone: 'neutral', reasons: item.warnings ?? [] };
    }
    if (item.isIncomplete) {
      return { text: '欠けの疑い', tone: 'caution', reasons: item.warnings ?? [] };
    }
    return super.judge(item);
  }

  private channelCell(item: RegisterItem): Node | string {
    if (item.state === 'new') {
      return '-';
    }
    const channel = this.channels.find(({ id }) => id === item.channelId);
    return emphasize(channel?.name ?? '未選択', channel === undefined);
  }

  private editCell(item: RegisterItem): Node | string {
    if (item.state === 'new') {
      return '-';
    }
    return iconButton('edit', `${item.title}を編集`, () => this.onEdit(item));
  }

  toRequest({ key, title, channelId, startAt, endAt }: RegisterItem): object {
    return { key, title, channelId, startAt, endAt };
  }

  async confirmText(count: number): Promise<string> {
    const text = `${count}件を録画済みに登録します。`;
    const incomplete = this.selectedItems.filter((item) => item.isIncomplete).length;
    if (incomplete === 0) {
      return text;
    }
    return `${text}\n\n注意: 欠けの疑いがある録画を${incomplete}件含みます。`;
  }

  override async load(): Promise<void> {
    this.channels = (await request<{ channels: Channel[] }>('channels')).channels;
    await super.load();
  }
}
