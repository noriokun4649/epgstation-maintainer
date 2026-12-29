import { errorMessage, RequestError } from '../common/errors.js';
import type { Database, Video } from '../database/database.js';
import type { EPGStation } from '../external/epgstation.js';
import { JobCancelledError, type Job } from '../jobs/jobs.js';
import type { Library } from '../library/library.js';

export interface Item {
  readonly key: number;
  readonly parent: string;
  readonly path: string;
  title: string;
  state: 'new' | 'ready' | 'error';
  message: string;
}

export type ItemRequest = Readonly<Record<string, unknown>> & { readonly key: number };
type Summary = Record<string, number>;

interface ExecutionResult {
  readonly videoId: number;
  readonly message: string;
}

function isItemRequest(value: unknown): value is ItemRequest {
  return typeof value === 'object' && value !== null && 'key' in value && typeof value.key === 'number';
}

/** 検索結果の保持と選択された項目の順次実行 */
export abstract class Feature<FeatureItem extends Item = Item> {
  abstract readonly name: string;
  protected readonly database: Database;
  protected readonly library: Library;
  protected readonly epgstation: EPGStation;
  private items = new Map<number, FeatureItem>();
  private summarize: ((items: readonly FeatureItem[]) => Summary) | null = null;

  constructor(database: Database, library: Library, epgstation: EPGStation) {
    this.database = database;
    this.library = library;
    this.epgstation = epgstation;
  }

  abstract scan(job: Job): Promise<string>;

  protected abstract execute(job: Job, item: FeatureItem, request: ItemRequest): Promise<ExecutionResult>;

  /** 検索結果の保存(件数は表示のたびに残りの項目から計算) */
  protected store(items: readonly FeatureItem[], summarize: (items: readonly FeatureItem[]) => Summary): string {
    this.items = new Map(items.map((item) => [item.key, item]));
    this.summarize = summarize;
    return `検索完了: ${items.length}件`;
  }

  toJSON(): object {
    const items = [...this.items.values()];
    return { items, summary: this.summarize?.(items) ?? null };
  }

  /** 他の処理で移動または削除された録画の除外 */
  discardOutdated(videos: ReadonlyMap<number, Video>): void {
    for (const item of this.items.values()) {
      if (this.isOutdated(item, videos)) {
        this.items.delete(item.key);
      }
    }
  }

  protected isOutdated(item: FeatureItem, videos: ReadonlyMap<number, Video>): boolean {
    const video = videos.get(item.key);
    return video?.parent !== item.parent || video.path !== item.path;
  }

  /** 要求に対応する未処理項目の一覧 */
  select(requests: unknown): { item: FeatureItem; request: ItemRequest }[] {
    if (!Array.isArray(requests) || requests.length === 0) {
      throw new RequestError('対象が未選択');
    }
    return requests.map((request: unknown) => {
      if (!isItemRequest(request)) {
        throw new RequestError('対象の形式が不正');
      }
      const item = this.items.get(request.key);
      if (item === undefined) {
        throw new RequestError('検索結果が古いため再検索が必要');
      }
      return { item, request };
    });
  }

  /** 選択項目の実行と完了した項目の除外(1件の失敗では継続) */
  async run(job: Job, requests: unknown, wantsThumbnail: boolean): Promise<string> {
    const selected = this.select(requests);
    job.report(0, selected.length, 'データベースをバックアップ中');
    await this.database.backup();
    for (const [index, { item, request }] of selected.entries()) {
      job.report(index, selected.length, item.title);
      try {
        const result = await this.execute(job, item, request);
        let { message } = result;
        if (wantsThumbnail) {
          message += await this.createThumbnail(result.videoId);
        }
        console.log(`${this.name}: ${item.title}: ${message}`);
        this.items.delete(item.key);
        job.succeeded += 1;
      } catch (error) {
        if (error instanceof JobCancelledError) {
          throw error;
        }
        item.state = 'error';
        item.message = errorMessage(error);
        job.failed += 1;
      }
    }
    return `完了: 成功 ${job.succeeded}件 / 失敗 ${job.failed}件`;
  }

  /** サムネイルの依頼と結果の補足文 */
  private async createThumbnail(videoId: number): Promise<string> {
    try {
      if (this.database.video(videoId)?.hasThumbnail !== 0) {
        return '';
      }
      await this.epgstation.requestThumbnail(videoId);
    } catch (error) {
      return ` (サムネイル依頼の失敗: ${errorMessage(error)})`;
    }
    return ' (サムネイル依頼済み)';
  }
}
