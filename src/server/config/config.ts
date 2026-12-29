import { readFileSync } from 'node:fs';
import path from 'node:path';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8890;
const MAX_PORT = 65535;
const DEFAULT_COMMAND = 'arib-b25-stream-test';
const DEFAULT_DATA_DIRECTORY = 'data';
const PACKAGE_FILE = new URL('../../../package.json', import.meta.url);

/** 起動時に決まる設定(画面からの変更は不可) */
export interface Config {
  readonly version: string;
  readonly host: string;
  readonly port: number;
  readonly settingsFile: string;
  readonly backupDirectory: string;
  readonly descrambleCommand: readonly string[];
  readonly allowedHosts: readonly string[];
}

function splitList(value: string, separator: RegExp | string): string[] {
  return value.split(separator).map((part) => part.trim()).filter((part) => part !== '');
}

function readVersion(): string {
  const { version } = JSON.parse(readFileSync(PACKAGE_FILE, 'utf8')) as { version: string };
  return version;
}

/** 環境変数からの設定の読み込み */
export function loadConfig(environment: NodeJS.ProcessEnv): Config {
  const port = Number(environment['PORT'] || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) {
    throw new Error('PORT が不正');
  }
  const dataDirectory = path.resolve(environment['DATA_DIRECTORY'] || DEFAULT_DATA_DIRECTORY);
  return {
    version: readVersion(),
    host: environment['HOST'] || DEFAULT_HOST,
    port,
    settingsFile: path.join(dataDirectory, 'settings.json'),
    backupDirectory: path.join(dataDirectory, 'backups'),
    descrambleCommand: splitList(environment['DESCRAMBLE_COMMAND'] || DEFAULT_COMMAND, /\s+/),
    allowedHosts: splitList(environment['ALLOWED_HOSTS'] ?? '', ',').map((name) => name.toLowerCase()),
  };
}
