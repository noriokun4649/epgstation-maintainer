import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import type { Stats } from 'node:fs';
import { chmod, chown, open, rename, rm, stat, statfs, utimes } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  MIN_SCRAMBLED_SAMPLE_RATIO, PACKET_SIZE, inspect, isTsName, sample, type Inspection,
} from '../broadcast/tsFile.js';
import type { Database, Video } from '../database/database.js';
import type { EPGStation } from '../external/epgstation.js';
import { mapConcurrent } from '../jobs/concurrent.js';
import type { Job } from '../jobs/jobs.js';
import { isRecent, type Library } from '../library/library.js';
import { Feature, type Item } from './feature.js';

const SAMPLE_CONCURRENCY = 4;
const MAX_SCRAMBLED_RATIO = 0.0001;
const MIN_SIZE_RATIO = 0.9;
const FREE_SPACE_RATIO = 1.1;
const POLL_INTERVAL = 1000;
const KILL_DELAY = 10_000;
const MAX_ERROR_LENGTH = 300;
const PERCENT = 100;
/** 1件の処理の段階 */
const STAGES = ['検査', '解除', '検証'] as const;

interface DescrambleItem extends Item {
  readonly startAt: number;
  readonly parent: string;
  readonly path: string;
  readonly size: number;
  readonly scramblingCount: number | null;
  readonly sampleRatio: number;
  readonly isScrambled: boolean;
}

/** 終了コード(起動の失敗では例外) */
async function waitExit(child: ChildProcess): Promise<number | null> {
  const [code] = await once(child, 'close');
  return code;
}

/** スクランブルが残ったTSの解除と上書き */
export class DescrambleFeature extends Feature<DescrambleItem> {
  readonly name = 'descramble';
  private readonly command: readonly string[];

  constructor(database: Database, library: Library, epgstation: EPGStation, command: readonly string[]) {
    super(database, library, epgstation);
    this.command = command;
  }

  /** DBの記録と抜き取り検査による検索 */
  async scan(job: Job): Promise<string> {
    const videos = this.database.videos().filter((video) => !video.isRecording && isTsName(video.path));
    let missing = 0;
    let done = 0;
    const found = await mapConcurrent(videos, SAMPLE_CONCURRENCY, async (video) => {
      job.report(done, videos.length, 'スクランブルを検査中');
      const file = this.library.resolve(video.parent, video.path);
      let item: DescrambleItem | null = null;
      if (file === null || await stat(file).catch(() => null) === null) {
        missing += 1;
      } else {
        item = await this.check(video, file);
      }
      done += 1;
      return item;
    });
    const items = found.filter((item) => item !== null).sort((left, right) => right.startAt - left.startAt);
    return this.store(items, (rest) => ({
      検査: videos.length - missing,
      該当: rest.length,
      所在不明のため対象外: missing,
    }));
  }

  /** 該当する場合の項目 */
  private async check(video: Video, file: string): Promise<DescrambleItem | null> {
    const { size } = await stat(file);
    const { scrambledRatio } = await sample(file);
    const isScrambled = scrambledRatio > MIN_SCRAMBLED_SAMPLE_RATIO;
    const isRecorded = (video.scramblingCount ?? 0) * PACKET_SIZE > size * MAX_SCRAMBLED_RATIO;
    if (!isScrambled && !isRecorded) {
      return null;
    }
    return {
      key: video.id,
      title: video.name,
      startAt: video.startAt,
      parent: video.parent,
      path: video.path,
      size,
      scramblingCount: video.scramblingCount,
      sampleRatio: scrambledRatio,
      isScrambled,
      state: 'ready',
      message: '',
    };
  }

  /** 1件の解除、検証、置き換え、DB更新 */
  protected async execute(job: Job, item: DescrambleItem) {
    const video = this.database.video(item.key);
    if (video === undefined || video.path !== item.path || video.parent !== item.parent) {
      throw new Error('検索後に登録内容が変化');
    }
    const source = this.library.require(video.parent, video.path);
    const before = await stat(source);
    if (isRecent(before.mtimeMs)) {
      throw new Error('更新直後のファイル(録画中の可能性)');
    }
    const finished = job.done;
    const report = (stage: typeof STAGES[number]) => (processed: number): void => {
      const ratio = Math.min(processed / Math.max(before.size, 1), 1);
      const done = finished + (STAGES.indexOf(stage) + ratio) / STAGES.length;
      job.report(done, job.total, `${stage} ${Math.floor(ratio * PERCENT)}%: ${item.title}`);
    };

    const original = await inspect(source, report('検査'));
    if (!original.isValid) {
      throw new Error('TSとして不正');
    }
    if (original.scrambledRatio <= MAX_SCRAMBLED_RATIO) {
      this.database.updateDescrambled(video, original.scrambled, before.size);
      return { videoId: item.key, message: '解除済みのファイル(DBのみ更新)' };
    }

    const folder = path.dirname(source);
    const space = await statfs(folder);
    if (space.bavail * space.bsize < before.size * FREE_SPACE_RATIO) {
      throw new Error('空き容量の不足');
    }
    const part = path.join(folder, `.epgstation-maintainer-${video.id}.part`);
    try {
      await this.decode(source, part, report('解除'));
      const result = await inspect(part, report('検証'));
      const { size } = await stat(part);
      this.verify(result, size, before.size);
      const after = await stat(source);
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
        throw new Error('処理中に元ファイルが変化');
      }
      const note = await this.copyAttributes(part, before);
      await rename(part, source);
      this.database.updateDescrambled(video, result.scrambled, size);
      return { videoId: item.key, message: `解除済み(残り ${result.scrambled}パケット)${note}` };
    } finally {
      await rm(part, { force: true });
    }
  }

  /** 解除コマンドの実行 */
  private async decode(source: string, part: string, report: (processed: number) => void): Promise<void> {
    const [program = '', ...parameters] = this.command;
    await using reader = await open(source, 'r');
    await using writer = await open(part, 'w');
    const child = spawn(program, parameters, { stdio: [reader.fd, writer.fd, 'pipe'] });
    let detail = '';
    child.stderr?.setEncoding('utf8').on('data', (text: string) => {
      detail = (detail + text).slice(-MAX_ERROR_LENGTH);
    });

    const exit = waitExit(child);
    // 進捗確認の失敗時における未処理例外の防止
    exit.catch(() => undefined);
    try {
      let isRunning = true;
      while (isRunning) {
        isRunning = await Promise.race([exit.then(() => false), sleep(POLL_INTERVAL, true)]);
        report((await writer.stat()).size);
      }
    } finally {
      await this.stop(child, exit);
    }
    const code = await exit;
    if (code !== 0) {
      throw new Error(`解除コマンドの異常終了(${code}): ${detail.trim()}`);
    }
    await writer.sync();
  }

  /** 残ったプロセスの終了 */
  private async stop(child: ChildProcess, exit: Promise<unknown>): Promise<void> {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), KILL_DELAY);
    await exit.catch(() => undefined);
    clearTimeout(timer);
  }

  /** 不合格の場合は例外 */
  private verify(result: Inspection, size: number, originalSize: number): void {
    if (!result.isValid) {
      throw new Error('解除結果がTSとして不正(元ファイルは変更なし)');
    }
    if (result.scrambledRatio > MAX_SCRAMBLED_RATIO) {
      throw new Error('解除後もスクランブルが残存(元ファイルは変更なし)');
    }
    if (size < originalSize * MIN_SIZE_RATIO) {
      throw new Error('解除結果のサイズ不足(元ファイルは変更なし)');
    }
  }

  /** 所有者、権限、日時の引き継ぎと失敗時の補足文 */
  private async copyAttributes(part: string, original: Stats): Promise<string> {
    try {
      await chown(part, original.uid, original.gid);
      await chmod(part, original.mode);
      await utimes(part, original.atime, original.mtime);
    } catch {
      return '（権限または所有者の引き継ぎ失敗）';
    }
    return '';
  }
}
