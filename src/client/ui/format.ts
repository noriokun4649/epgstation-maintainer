const JST_OFFSET = 9 * 60 * 60 * 1000;
const MILLISECONDS = 1000;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const DATE_TIME_LENGTH = 16;
const PERCENT = 100;
const GB_DIGITS = 2;
const MB_DIGITS = 1;
const BYTES_PER_MB = 1000 * 1000;
const BYTES_PER_GB = 1000 * BYTES_PER_MB;

export function formatSize(size: number): string {
  if (size < BYTES_PER_MB) {
    return `${size.toLocaleString()} バイト`;
  }
  if (size >= BYTES_PER_GB) {
    return `${(size / BYTES_PER_GB).toFixed(GB_DIGITS)} GB`;
  }
  return `${(size / BYTES_PER_MB).toFixed(MB_DIGITS)} MB`;
}

/** 小数点以下を切り捨てた百分率 */
export function formatPercent(ratio: number): string {
  return `${Math.floor(ratio * PERCENT)}%`;
}

/** 符号付きのサイズ差 */
export function formatDifference(from: number, to: number): string {
  let sign = '+';
  if (to < from) {
    sign = '-';
  }
  return `${sign}${formatSize(Math.abs(to - from))}`;
}

export function formatDuration(time: number): string {
  const seconds = Math.round(time / MILLISECONDS);
  const parts: [number, string][] = [
    [Math.floor(seconds / SECONDS_PER_HOUR), '時間'],
    [Math.floor((seconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE), '分'],
    [seconds % SECONDS_PER_MINUTE, '秒'],
  ];
  return parts.filter(([value]) => value > 0).map(([value, unit]) => `${value}${unit}`).join('') || '0秒';
}

/** 日時入力欄用の日本時間 */
export function toInputDate(time: number | null): string {
  if (time === null) {
    return '';
  }
  return new Date(time + JST_OFFSET).toISOString().slice(0, DATE_TIME_LENGTH);
}

export function fromInputDate(text: string): number | null {
  const time = Date.parse(`${text}Z`);
  if (Number.isNaN(time)) {
    return null;
  }
  return time - JST_OFFSET;
}

export function formatDate(time: number | null): string {
  if (time === null) {
    return '日時不明';
  }
  return toInputDate(time).replace('T', ' ').replaceAll('-', '/');
}

/** 文字幅と大文字小文字を区別しない検索用文字列 */
export function toSearchText(text: string): string {
  return text.normalize('NFKC').toLowerCase();
}
