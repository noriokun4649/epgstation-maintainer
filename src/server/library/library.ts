import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { mapConcurrent } from '../jobs/concurrent.js';
import type { Job } from '../jobs/jobs.js';

const HIDDEN_PREFIX = '.';
const STAT_CONCURRENCY = 8;
const RECENT_PERIOD = 600_000;

export interface MediaFile {
  readonly parent: string;
  /** 保存先からの相対パス */
  readonly path: string;
  readonly name: string;
  readonly size: number;
  readonly modifiedAt: number;
}

/** 録画中の可能性がある更新直後のファイル */
export const isRecent = (modifiedAt: number): boolean => Date.now() - modifiedAt < RECENT_PERIOD;

export const baseName = (file: string): string => file.slice(file.lastIndexOf('/') + 1);

/** 合成文字の差を除いた保存先とパスの比較用文字列 */
export const locationKey = (parent: string, file: string): string => `${parent}\0${file.normalize('NFC')}`;

export class Library {
  private readonly roots: ReadonlyMap<string, string>;

  constructor(roots: ReadonlyMap<string, string>) {
    this.roots = roots;
  }

  /** 実ファイルのパス(保存先名が未設定または範囲外の場合はnull) */
  resolve(parent: string, file: string): string | null {
    const root = this.roots.get(parent);
    if (root === undefined) {
      return null;
    }
    const full = path.resolve(root, file);
    if (!full.startsWith(root + path.sep)) {
      return null;
    }
    return full;
  }

  /** 解決不可の場合に例外となるresolve */
  require(parent: string, file: string): string {
    const full = this.resolve(parent, file);
    if (full === null) {
      throw new Error(`保存先が未設定: ${parent}`);
    }
    return full;
  }

  hasRoot(parent: string): boolean {
    return this.roots.has(parent);
  }

  /** ファイルの有無(保存先名が未設定の場合はfalse) */
  async exists(parent: string, file: string): Promise<boolean> {
    const full = this.resolve(parent, file);
    if (full === null) {
      return false;
    }
    try {
      await stat(full);
      return true;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return false;
      }
      throw error;
    }
  }

  /** NASの接続切れによる誤判定の防止(空の保存先では例外) */
  async ensureAvailable(parent: string): Promise<void> {
    const root = this.roots.get(parent);
    if (root !== undefined && (await readdir(root)).length === 0) {
      throw new Error(`保存先が空(NASの未接続の可能性): ${parent} (${root})`);
    }
  }

  /** 全保存先のファイル一覧 */
  async scan(job: Job): Promise<MediaFile[]> {
    const files: MediaFile[] = [];
    for (const [parent, root] of this.roots) {
      const folders = [''];
      for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
        job.report(0, 0, `ファイルを走査中: ${files.length}件`);
        const entries = await readdir(path.join(root, folder), { withFileTypes: true });
        const visible = entries.filter((entry) => !entry.name.startsWith(HIDDEN_PREFIX));
        for (const entry of visible.filter((item) => item.isDirectory())) {
          folders.push(path.posix.join(folder, entry.name));
        }
        const names = visible.filter((entry) => !entry.isDirectory()).map((entry) => entry.name);
        const found = await mapConcurrent(names, STAT_CONCURRENCY, async (name) => {
          const file = path.posix.join(folder, name);
          const status = await stat(path.join(root, file)).catch(() => null);
          if (status === null || !status.isFile()) {
            return null;
          }
          return { parent, path: file, name, size: status.size, modifiedAt: status.mtimeMs };
        });
        files.push(...found.filter((file) => file !== null));
      }
    }
    return files;
  }
}
