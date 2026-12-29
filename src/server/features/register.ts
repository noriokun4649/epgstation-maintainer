import { stat } from 'node:fs/promises';
import { measureDuration, measureSpan } from '../broadcast/clock.js';
import { findRates, isShortage, isSmallSize, measureCoverage } from '../broadcast/coverage.js';
import { analyzeProgram, parseFileName, type ProgramInfo } from '../broadcast/programInfo.js';
import { isTsName } from '../broadcast/tsFile.js';
import { errorMessage } from '../common/errors.js';
import type { Video } from '../database/database.js';
import { mapConcurrent } from '../jobs/concurrent.js';
import type { Job } from '../jobs/jobs.js';
import { baseName, isRecent, locationKey, type MediaFile } from '../library/library.js';
import { Feature, type Item, type ItemRequest } from './feature.js';

const ANALYZE_CONCURRENCY = 4;

interface RegisterItem extends Item {
  startAt: number | null;
  endAt: number | null;
  channelId: number | null;
  readonly parent: string;
  readonly path: string;
  readonly size: number;
  /** 番組のうち録画済みの割合(不明の場合はnull) */
  coverage: number | null;
  /** 同じチャンネルの登録済み録画からの容量の目安(不明の場合はnull) */
  expectedSize: number | null;
  isIncomplete: boolean;
  warnings: string[];
  isRecommended: boolean;
}

interface ScanDetail {
  readonly warnings: readonly string[];
  program: ProgramInfo | null;
}

/** 登録済みの情報 */
interface Known {
  readonly programs: ReadonlySet<string>;
  readonly channels: ReadonlySet<number>;
  /** チャンネルごとの標準的なビットレート */
  readonly rates: ReadonlyMap<number, number>;
}

/** 欠けの判定結果 */
interface Completeness {
  readonly coverage: number | null;
  readonly expectedSize: number | null;
  readonly problems: readonly string[];
}

const programKey = (channelId: number | null, startAt: number | null): string => `${channelId}:${startAt}`;

function requireTime(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error('開始時刻または終了時刻が不正');
  }
  return value;
}

/** TSファイルだけが存在する録画の新規登録 */
export class RegisterFeature extends Feature<RegisterItem> {
  readonly name = 'register';
  private details = new Map<number, ScanDetail>();

  /** 未登録のTSファイルの検索と番組情報の解析 */
  async scan(job: Job): Promise<string> {
    const videos = this.database.videos();
    const files = await this.library.scan(job);
    const existing = new Set(files.map((file) => locationKey(file.parent, file.path)));
    const registered = new Set(videos.map((video) => locationKey(video.parent, video.path)));
    const missing = videos.filter((video) => !existing.has(locationKey(video.parent, video.path)));
    const toName = (file: { path: string }): string => baseName(file.path).normalize('NFC');
    const names = new Set(videos.map(toName));
    const missingNames = new Set(missing.map(toName));
    const missingSizes = new Set(missing.map((video) => video.size));

    const targets = files.filter((file) => isTsName(file.name) && !registered.has(locationKey(file.parent, file.path)));
    const unmoved = targets.filter((file) => !missingNames.has(toName(file)));
    const stable = unmoved.filter((file) => file.size > 0 && !isRecent(file.modifiedAt));
    const details = new Map<number, ScanDetail>();
    const items = stable
      .sort((left, right) => locationKey(left.parent, left.path).localeCompare(locationKey(right.parent, right.path)))
      .map((file, key) => {
        const warnings: string[] = [];
        if (names.has(toName(file))) {
          warnings.push('同名のファイルが登録済み');
        }
        if (missingSizes.has(file.size)) {
          warnings.push('所在不明の録画とサイズが一致(改名の可能性)');
        }
        details.set(key, { warnings, program: null });
        return this.toItem(key, file, warnings);
      });
    this.details = details;
    const message = this.store(items, (rest) => ({
      未登録: rest.length,
      移動の候補のため対象外: targets.length - unmoved.length,
      空または更新直後のため対象外: unmoved.length - stable.length,
    }));
    await this.analyzeItems(job, items);
    return `${message} / 解析失敗: ${job.failed}件`;
  }

  protected override isOutdated(item: RegisterItem, videos: ReadonlyMap<number, Video>): boolean {
    for (const { parent, path } of videos.values()) {
      if (parent === item.parent && path === item.path) {
        return true;
      }
    }
    return false;
  }

  private toItem(key: number, file: MediaFile, warnings: string[]): RegisterItem {
    const { name, startAt } = parseFileName(file.path);
    return {
      key,
      title: name,
      startAt,
      endAt: null,
      channelId: null,
      parent: file.parent,
      path: file.path,
      size: file.size,
      coverage: null,
      expectedSize: null,
      isIncomplete: false,
      warnings,
      isRecommended: false,
      state: 'new',
      message: '',
    };
  }

  /** 選択項目の番組情報の再解析 */
  async analyze(job: Job, requests: unknown): Promise<string> {
    await this.analyzeItems(job, this.select(requests).map(({ item }) => item));
    return `解析完了: 成功 ${job.succeeded}件 / 失敗 ${job.failed}件`;
  }

  private async analyzeItems(job: Job, items: readonly RegisterItem[]): Promise<void> {
    const videos = this.database.videos();
    const known: Known = {
      programs: new Set(videos.map((video) => programKey(video.channelId, video.startAt))),
      channels: new Set(this.database.channels().map((channel) => channel.id)),
      rates: findRates(videos
        .filter((video) => video.size > 0 && video.endAt > video.startAt && isTsName(video.path))
        .map(({ channelId, size, startAt, endAt }) => ({ channelId, size, duration: endAt - startAt }))),
    };
    await mapConcurrent(items, ANALYZE_CONCURRENCY, async (item) => {
      job.report(job.succeeded + job.failed, items.length, `番組情報を解析中: ${item.title}`);
      try {
        const file = this.library.require(item.parent, item.path);
        const program = await analyzeProgram(file);
        this.apply(item, program, await this.checkCompleteness(file, item.size, program, known), known);
        job.succeeded += 1;
      } catch (error) {
        item.state = 'error';
        item.message = `解析失敗: ${errorMessage(error)}`;
        job.failed += 1;
      }
    });
  }

  /** 録画時間と容量による欠けの判定 */
  private async checkCompleteness(
    file: string, size: number, program: ProgramInfo, known: Known,
  ): Promise<Completeness> {
    const { channelId, startAt, endAt, isScheduled } = program;
    if (startAt === null || endAt === null || startAt >= endAt) {
      return { coverage: null, expectedSize: null, problems: [] };
    }
    const problems: string[] = [];
    const span = { startAt, endAt };
    let coverage: number | null = null;
    if (isScheduled) {
      const duration = await measureDuration(file);
      let result = measureCoverage(span, null, duration);
      if (duration === null || isShortage(endAt - startAt - duration, span)) {
        result = measureCoverage(span, await measureSpan(file), duration);
      }
      coverage = result.coverage;
      if (result.isShort) {
        problems.push('録画時間の不足');
      }
    }
    const rate = known.rates.get(channelId ?? 0);
    if (isSmallSize(size, endAt - startAt, rate)) {
      problems.push('容量不足');
    }
    let expectedSize: number | null = null;
    if (rate !== undefined) {
      expectedSize = Math.round(rate * (endAt - startAt));
    }
    return { coverage, expectedSize, problems };
  }

  /** 解析結果の反映 */
  private apply(item: RegisterItem, program: ProgramInfo, completeness: Completeness, known: Known): void {
    const detail = this.detail(item);
    detail.program = program;
    const { coverage, expectedSize, problems } = completeness;
    const warnings = [...problems, ...detail.warnings, ...program.warnings];
    let { channelId } = program;
    if (channelId !== null && !known.channels.has(channelId)) {
      warnings.push(`EPGStationにないチャンネル: ${channelId}`);
      channelId = null;
    }
    if (known.programs.has(programKey(channelId, program.startAt))) {
      warnings.push('同じ番組が登録済み');
    }
    item.title = program.name;
    item.startAt = program.startAt;
    item.endAt = program.endAt;
    item.channelId = channelId;
    item.coverage = coverage;
    item.expectedSize = expectedSize;
    item.isIncomplete = problems.length > 0;
    item.warnings = warnings;
    item.isRecommended = warnings.length === 0;
    item.state = 'ready';
    item.message = '';
  }

  private detail(item: RegisterItem): ScanDetail {
    const detail = this.details.get(item.key);
    if (detail === undefined) {
      throw new Error('検索結果が古いため再検索が必要');
    }
    return detail;
  }

  /** 1件の新規登録(画面での修正を優先) */
  protected async execute(_job: Job, item: RegisterItem, request: ItemRequest) {
    const { program } = this.detail(item);
    if (program === null) {
      throw new Error('番組情報が未解析');
    }
    const name = String(request['title'] ?? '').replaceAll('\0', '').trim();
    if (name === '') {
      throw new Error('番組名が空');
    }
    const channel = this.database.channels().find(({ id }) => id === request['channelId']);
    if (channel === undefined) {
      throw new Error('チャンネルが未選択');
    }
    const startAt = requireTime(request['startAt']);
    const endAt = requireTime(request['endAt']);
    if (startAt >= endAt) {
      throw new Error('終了時刻が開始時刻以前');
    }
    const { size } = await stat(this.library.require(item.parent, item.path));
    const complete = { ...program, name, channelId: channel.id, startAt, endAt };
    const videoId = this.database.register(complete, item.parent, item.path, size);
    return { videoId, message: '登録済み' };
  }
}
