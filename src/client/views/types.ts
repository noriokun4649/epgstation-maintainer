export interface Item {
  key: number;
  title: string;
  startAt: number | null;
  parent: string;
  path: string;
  size: number;
  state: 'new' | 'ready' | 'error';
  message: string;
  isRecommended?: boolean;
  warnings?: string[];
}

/** 別の録画に登録済みの同名ファイル */
export interface RegisteredFile {
  videoId: number;
  parent: string;
  path: string;
  size: number;
}

/** 判定と理由 */
export interface Judgement {
  text: string;
  tone: 'good' | 'caution' | 'neutral';
  reasons: string[];
}

export interface Column<ViewItem> {
  label: string;
  isNumeric?: boolean;
  cell(item: ViewItem): Node | string;
}
