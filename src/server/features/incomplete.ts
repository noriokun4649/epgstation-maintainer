import { stat } from 'node:fs/promises';
import { measureDuration, measureSpan, type TimeSpan } from '../broadcast/clock.js';
import {
  findRates, isShortage, isSmallSize, lengthOf, measureCoverage, type Coverage,
} from '../broadcast/coverage.js';
import { readProgramEvent } from '../broadcast/programInfo.js';
import { isTsName, MIN_SCRAMBLED_SAMPLE_RATIO, sample } from '../broadcast/tsFile.js';
import type { Video } from '../database/database.js';
import { mapConcurrent } from '../jobs/concurrent.js';
import type { Job } from '../jobs/jobs.js';
import { isRecent } from '../library/library.js';
import { Feature, type Item } from './feature.js';

const CONCURRENCY = 4;
const MAX_START_GAP = 600_000;

interface IncompleteItem extends Item, Coverage {
  readonly startAt: number;
  readonly parent: string;
  readonly path: string;
  readonly size: number;
  /** 番組の時間とその情報源 */
  readonly program: TimeSpan;
  readonly source: 'TS' | 'DB';
  /** 同じチャンネルの標準的なビットレートからの目安(不明の場合はnull) */
  readonly expectedSize: number | null;
  readonly isSmall: boolean;
  /** 同じ番組の欠けていない録画 */
  readonly completeCopy: string | null;
  readonly isProtected: boolean;
  readonly isRecommended: boolean;
}

interface Measurement {
  readonly video: Video;
  readonly file: string;
  readonly size: number;
  readonly modifiedAt: number;
  readonly duration: number | null;
}

interface Copy {
  readonly parent: string;
  readonly path: string;
}

function isComplete({ video, duration }: Measurement): boolean {
  return duration !== null && !isShortage(lengthOf(video) - duration, video);
}

/** 番組名と概要による比較用文字列(概要なしの場合はnull) */
function programKey(video: Video): string | null {
  if (!video.description) {
    return null;
  }
  return `${video.name}\0${video.description}`.normalize('NFKC');
}

/** 欠けている録画の検索とEPGStationによる削除 */
export class IncompleteFeature extends Feature<IncompleteItem> {
  readonly name = 'incomplete';
  private measurements = new Map<number, Measurement>();
  private copies = new Map<number, Copy>();

  /** 長さによる絞り込みと疑いのある録画の詳細検査 */
  async scan(job: Job): Promise<string> {
    const videos = this.database.videos()
      .filter((video) => !video.isRecording && isTsName(video.path) && lengthOf(video) > 0);
    let done = 0;
    const measured = await mapConcurrent(videos, CONCURRENCY, async (video) => {
      job.report(done, videos.length, '録画の長さを検査中');
      const result = await this.measure(video);
      done += 1;
      return result;
    });
    const measurements = measured.filter((entry) => entry !== null);
    const complete = measurements.filter(isComplete);
    const rates = findRates(complete.map(({ video, size, duration }) => (
      { channelId: video.channelId, size, duration: duration ?? 1 }
    )));
    const isSmall = ({ video, size, duration }: Measurement): boolean => (
      duration !== null && isSmallSize(size, duration, rates.get(video.channelId))
    );
    const suspects = measurements.filter((entry) => !isComplete(entry) || isSmall(entry));
    const copies = Map.groupBy(complete.filter((entry) => !isSmall(entry)), ({ video }) => programKey(video));

    this.copies = new Map();
    done = 0;
    const items = await mapConcurrent(suspects, CONCURRENCY, async (entry) => {
      job.report(done, suspects.length, `欠けを確認中: ${entry.video.name}`);
      const key = programKey(entry.video);
      let candidates: Measurement[] = [];
      if (key !== null) {
        candidates = copies.get(key) ?? [];
      }
      const item = await this.inspect(entry, isSmall(entry), rates.get(entry.video.channelId), candidates);
      done += 1;
      return item;
    });
    const found = items.filter((item) => item !== null).sort((left, right) => right.startAt - left.startAt);
    this.measurements = new Map(suspects.map((entry) => [entry.video.id, entry]));
    return this.store(found, (rest) => ({
      検査: measurements.length,
      欠けの疑い: rest.length,
      ファイルなしまたは更新直後のため対象外: videos.length - measurements.length,
    }));
  }

  private async measure(video: Video): Promise<Measurement | null> {
    const file = this.library.resolve(video.parent, video.path);
    const status = file && await stat(file).catch(() => null);
    if (!file || !status || isRecent(status.mtimeMs)) {
      return null;
    }
    const duration = await measureDuration(file);
    return { video, file, size: status.size, modifiedAt: status.mtimeMs, duration };
  }

  /** TS優先の番組情報(別番組と思われる場合はDB) */
  private async findProgram({ video, file }: Measurement): Promise<{ program: TimeSpan; source: 'TS' | 'DB' }> {
    const event = await readProgramEvent(file).catch(() => null);
    if (event !== null && event.startAt !== null && event.duration) {
      const isSameTime = Math.abs(event.startAt - video.startAt) <= MAX_START_GAP;
      if (isSameTime && event.name.normalize('NFKC') === video.name.normalize('NFKC')) {
        return { program: { startAt: event.startAt, endAt: event.startAt + event.duration }, source: 'TS' };
      }
    }
    return { program: { startAt: video.startAt, endAt: video.endAt }, source: 'DB' };
  }

  /** 詳細検査の結果(問題なしの場合はnull) */
  private async inspect(
    entry: Measurement, isSmall: boolean, rate: number | undefined, candidates: readonly Measurement[],
  ): Promise<IncompleteItem | null> {
    const { video, file, size, duration } = entry;
    const { program, source } = await this.findProgram(entry);
    const result = measureCoverage(program, await measureSpan(file), duration);
    if (!result.isShort && !isSmall) {
      return null;
    }
    const copy = await this.findCopy(video, candidates);
    let expectedSize: number | null = null;
    if (rate !== undefined) {
      expectedSize = Math.round(rate * lengthOf(program));
    }
    const isProtected = video.isProtected !== 0;
    return {
      ...result,
      key: video.id,
      title: video.name,
      startAt: video.startAt,
      parent: video.parent,
      path: video.path,
      size,
      program,
      source,
      expectedSize,
      isSmall,
      completeCopy: copy,
      isProtected,
      isRecommended: !isProtected && (size === 0 || copy !== null),
      state: 'ready',
      message: '',
    };
  }

  /** スクランブルのない同じ番組の完全な録画 */
  private async findCopy(video: Video, candidates: readonly Measurement[]): Promise<string | null> {
    for (const candidate of candidates) {
      const { scrambledRatio } = await sample(candidate.file);
      if (candidate.video.id !== video.id && scrambledRatio <= MIN_SCRAMBLED_SAMPLE_RATIO) {
        const { parent, path } = candidate.video;
        this.copies.set(video.id, { parent, path });
        return `${parent}: ${path}`;
      }
    }
    return null;
  }

  /** 1件の削除(直前に検査時からの変化を確認) */
  protected async execute(_job: Job, item: IncompleteItem) {
    const measurement = this.measurements.get(item.key);
    const video = this.database.video(item.key);
    if (measurement === undefined || video?.parent !== item.parent || video.path !== item.path) {
      throw new Error('検索後に登録内容が変化');
    }
    const status = await stat(measurement.file);
    if (status.size !== measurement.size || status.mtimeMs !== measurement.modifiedAt) {
      throw new Error('検索後にファイルが変化');
    }
    const copy = this.copies.get(item.key);
    if (copy !== undefined && !await this.library.exists(copy.parent, copy.path)) {
      throw new Error('残す対象の完全な録画が存在しないため中止');
    }
    await this.epgstation.deleteVideo(item.key);
    if (this.database.video(item.key) !== undefined) {
      throw new Error('EPGStationでの削除を確認できない');
    }
    return { videoId: item.key, message: 'ファイルとデータベースから削除済み' };
  }
}
