import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { RequestError } from '../common/errors.js';

const JSON_INDENT = 2;

interface RecordedRoot {
  readonly name: string;
  readonly path: string;
}

/** 画面から変更する設定 */
export interface Settings {
  readonly databasePath: string;
  readonly recorded: readonly RecordedRoot[];
  readonly epgstationUrl: string;
  readonly mirakurunUrl: string;
}

export const DEFAULT_SETTINGS: Settings = {
  databasePath: '',
  recorded: [],
  epgstationUrl: 'http://host.docker.internal:8888',
  mirakurunUrl: 'http://host.docker.internal:40772',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseText(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new RequestError(`${label}の形式が不正`);
  }
  return value.trim();
}

function parsePath(value: unknown, label: string): string {
  const text = parseText(value, label);
  if (!path.isAbsolute(text)) {
    throw new RequestError(`${label}は絶対パスで指定`);
  }
  return path.resolve(text);
}

/** 末尾の/を除いたURI(空の場合は未使用) */
export function parseUrl(value: unknown, label: string): string {
  const text = parseText(value, label);
  if (text === '') {
    return '';
  }
  const url = URL.parse(text);
  if (url === null || !['http:', 'https:'].includes(url.protocol)) {
    throw new RequestError(`${label}はhttpまたはhttpsのURIで指定`);
  }
  return url.href.replace(/\/+$/, '');
}

/** 形式の検証(ファイルの有無は対象外) */
export function parseSettings(value: Record<string, unknown>): Settings {
  const { recorded } = value;
  if (!Array.isArray(recorded) || recorded.length === 0) {
    throw new RequestError('保存先が未設定');
  }
  const roots = recorded.map((root: unknown) => {
    if (!isRecord(root)) {
      throw new RequestError('保存先の形式が不正');
    }
    const name = parseText(root['name'], '保存先名');
    if (name === '') {
      throw new RequestError('保存先名が空');
    }
    return { name, path: parsePath(root['path'], `保存先 ${name} のパス`) };
  });
  if (new Set(roots.map((root) => root.name)).size !== roots.length) {
    throw new RequestError('保存先名が重複');
  }
  return {
    databasePath: parsePath(value['databasePath'], 'データベースのパス'),
    recorded: roots,
    epgstationUrl: parseUrl(value['epgstationUrl'], 'EPGStationのURI'),
    mirakurunUrl: parseUrl(value['mirakurunUrl'], 'MirakurunのURI'),
  };
}

/** 保存済みの設定(未保存の場合はnull) */
export async function loadSettings(file: string): Promise<Settings | null> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) {
    throw new Error('設定ファイルの形式が不正');
  }
  return parseSettings(value);
}

export async function saveSettings(file: string, settings: Settings): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  await writeFile(temporary, `${JSON.stringify(settings, null, JSON_INDENT)}\n`);
  await rename(temporary, file);
}
