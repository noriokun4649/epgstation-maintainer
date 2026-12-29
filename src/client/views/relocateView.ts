import { element } from '../ui/dom.js';
import { formatDifference, formatSize } from '../ui/format.js';
import { describeRegistered, emphasize, folderOf, splitPath, withNotes } from './cells.js';
import type { Column, Item, Judgement, RegisteredFile } from './types.js';
import { View } from './view.js';

interface Candidate {
  parent: string;
  path: string;
  size: number;
  reason: 'name' | 'size';
}

interface RelocateItem extends Item {
  registered: RegisteredFile | null;
  candidates: Candidate[];
  candidate?: number;
}

export class RelocateView extends View<RelocateItem> {
  readonly name = 'relocate';
  readonly title = '移動の反映';
  readonly description = '移動済みの録画ファイルを検索してデータベースのパスを現在の場所に更新します。録画ファイルへの変更はありません。';
  readonly runLabel = 'パスを更新';
  override readonly recommendation = '同名の移動先が1件のみでサイズが登録と一致';
  protected readonly details: Column<RelocateItem>[] = [
    { label: '登録フォルダー', cell: folderOf },
    { label: '移動先フォルダー', cell: (item) => this.destinationCell(item) },
    { label: '登録サイズ', isNumeric: true, cell: (item) => formatSize(item.size) },
    { label: '実際のサイズ', isNumeric: true, cell: (item) => this.compareSize(item, (size) => formatSize(size)) },
    { label: 'サイズ差', isNumeric: true, cell: (item) => this.compareSize(item, (size) => this.describeDifference(item, size)) },
  ];

  override isSelectable(item: RelocateItem): boolean {
    return item.candidates.length > 0;
  }

  protected override judge(item: RelocateItem): Judgement {
    const candidate = this.candidateOf(item);
    if (candidate === undefined && item.registered !== null) {
      return { text: '重複登録', tone: 'neutral', reasons: [describeRegistered(item.registered)] };
    }
    if (candidate === undefined) {
      return { text: '候補なし', tone: 'neutral', reasons: [] };
    }
    const { text, tone } = super.judge(item);
    const reasons: string[] = [];
    if (item.candidates.length > 1) {
      reasons.push(`移動先の候補が${item.candidates.length}件`);
    }
    if (candidate.reason === 'size') {
      reasons.push('ファイル名の不一致');
    }
    if (candidate.size !== item.size) {
      reasons.push('サイズ不一致');
    }
    return { text, tone, reasons };
  }

  private candidateOf(item: RelocateItem): Candidate | undefined {
    return item.candidates[item.candidate ?? 0];
  }

  private describeDifference(item: RelocateItem, size: number): string {
    if (size === item.size) {
      return '一致';
    }
    return formatDifference(item.size, size);
  }

  private compareSize(item: RelocateItem, format: (size: number) => string): Node | string {
    const file = this.candidateOf(item) ?? item.registered;
    if (file === null) {
      return '-';
    }
    return emphasize(format(file.size), file.size !== item.size);
  }

  private destinationCell(item: RelocateItem): Node | string {
    const candidate = this.candidateOf(item);
    if (candidate === undefined && item.registered !== null) {
      return withNotes(folderOf(item.registered), [`ID ${item.registered.videoId}に登録済み`]);
    }
    if (candidate === undefined) {
      return '-';
    }
    if (item.candidates.length > 1) {
      return this.candidateSelect(item);
    }
    if (candidate.reason === 'size') {
      return withNotes(folderOf(candidate), [splitPath(candidate.path).name]);
    }
    return folderOf(candidate);
  }

  private candidateSelect(item: RelocateItem): HTMLSelectElement {
    const select = element('select', { ariaLabel: `${item.title}の移動先` });
    select.append(...item.candidates.map((candidate, index) => element('option', {
      value: String(index), textContent: `${folderOf(candidate)} (${formatSize(candidate.size)})`,
    })));
    select.value = String(item.candidate ?? 0);
    select.addEventListener('change', () => {
      this.edit(item, { candidate: Number(select.value) });
      this.onChange();
    });
    return select;
  }

  toRequest({ key, candidate = 0 }: RelocateItem): object {
    return { key, candidate };
  }

  async confirmText(count: number): Promise<string> {
    return `${count}件の登録パスを更新します。更新後にEPGStationで録画を削除すると移動先のファイルも削除されます。`;
  }
}
