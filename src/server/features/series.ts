const DIGIT = '[\\d０-９]';
const NUMBER = `(?:${DIGIT}+|[一二三四五六七八九十百]+)`;
/** 話数の表記 */
const EPISODE_PATTERN = new RegExp(
  `[#＃♯]\\s*${DIGIT}+|第\\s*${NUMBER}\\s*[話回夜章集]|[(（]${DIGIT}+[)）]|(?:episode|ep\\.?)\\s*${DIGIT}+`, 'i',
);
/** 副題や出演者などの開始位置 */
const SUBTITLE_PATTERN = /[「『【＜<▼▽★☆◆◇■●]/;
/** [字]や[新]などの番組記号 */
const MARK_PATTERN = /[[［][^\]］]{1,4}[\]］]/g;
/** 番組名の先頭の放送枠表記 */
const PREFIX_PATTERN = /^(?:TV|ＴＶ)?アニメ(?=[\s「『])\s*/;
const QUOTED_TITLE_PATTERN = /^[「『【＜<][^」』】＞>]*[」』】＞>]/;
const QUOTES_PATTERN = /[「『【＜<」』】＞>]/g;
const EDGE_PATTERN = /^[\s・:：~～\-－]+|[\s・:：~～\-－]+$/g;
const RESERVED_CHARACTERS = new Map([
  ['/', '／'], ['\\', '￥'], [':', '：'], ['*', '＊'], ['?', '？'], ['"', '”'], ['<', '＜'], ['>', '＞'], ['|', '｜'],
]);
const MAX_FOLDER_BYTES = 200;
const MIN_FOLDER_LENGTH = 4;

interface SeriesTitle {
  readonly title: string;
  readonly hasEpisode: boolean;
}

function removeDecorations(name: string): string {
  return name.replace(MARK_PATTERN, ' ').trim().replace(PREFIX_PATTERN, '');
}

/** 番組名からのシリーズ名と話数の有無 */
export function parseSeries(name: string): SeriesTitle {
  const text = removeDecorations(name);
  const episode = EPISODE_PATTERN.exec(text);
  let end = text.length;
  if (episode !== null && episode.index > 0) {
    end = episode.index;
  }
  // 括弧で始まる番組名での最初の括弧内の採用
  const quoted = QUOTED_TITLE_PATTERN.exec(text)?.[0];
  let title = text.slice(0, end);
  if (quoted !== undefined) {
    title = quoted.replace(QUOTES_PATTERN, '');
  } else {
    const subtitle = title.search(SUBTITLE_PATTERN);
    if (subtitle > 0) {
      title = title.slice(0, subtitle);
    }
  }
  return { title: title.replace(EDGE_PATTERN, ''), hasEpisode: episode !== null };
}

/** 文字幅、大文字小文字、空白、記号の差を除いた比較用文字列 */
export function seriesKey(title: string): string {
  return title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/** フォルダー名として使用可能な文字列 */
export function toFolderName(title: string): string {
  const name = title.replace(/[/\\:*?"<>|]/g, (char) => RESERVED_CHARACTERS.get(char) ?? char);
  let result = '';
  for (const char of name) {
    if (Buffer.byteLength(result + char) > MAX_FOLDER_BYTES) {
      break;
    }
    result += char;
  }
  return result.replace(/^[.\s]+|[.\s]+$/g, '');
}

interface FolderMatch {
  readonly folder: string;
  /** 番組名の先頭での一致 */
  readonly isPrefix: boolean;
}

/** 番組名に含まれる最も長いフォルダー名(同じ長さでは先の候補を優先) */
export function matchFolder(name: string, folders: readonly string[]): FolderMatch | null {
  const text = seriesKey(removeDecorations(name));
  let best: FolderMatch | null = null;
  let bestLength = 0;
  for (const folder of folders) {
    const key = seriesKey(folder);
    const index = text.indexOf(key);
    if (key.length < MIN_FOLDER_LENGTH || index < 0) {
      continue;
    }
    const isPrefix = index === 0;
    if (key.length > bestLength || (key.length === bestLength && isPrefix && !best?.isPrefix)) {
      best = { folder, isPrefix };
      bestLength = key.length;
    }
  }
  return best;
}
