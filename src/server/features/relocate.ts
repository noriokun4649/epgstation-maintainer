import { stat } from 'node:fs/promises';
import type { Video } from '../database/database.js';
import type { Job } from '../jobs/jobs.js';
import { findMissing, type Candidate, type MissingVideo, type RegisteredFile } from '../library/missing.js';
import { Feature, type Item, type ItemRequest } from './feature.js';

interface RelocateItem extends Item {
  readonly startAt: number;
  readonly parent: string;
  readonly path: string;
  readonly size: number;
  readonly candidates: readonly Candidate[];
  readonly registered: RegisteredFile | null;
  readonly isRecommended: boolean;
}

/** ファイル移動へのデータベースの追随 */
export class RelocateFeature extends Feature<RelocateItem> {
  readonly name = 'relocate';
  private videos = new Map<number, Video>();

  /** 登録パスにないファイルと移動先候補の検索 */
  async scan(job: Job): Promise<string> {
    const videos = this.database.videos();
    const missing = findMissing(videos, await this.library.scan(job));
    this.videos = new Map(missing.map(({ video }) => [video.id, video]));
    return this.store(missing.map((entry) => this.toItem(entry)), (items) => ({
      登録: videos.length,
      所在不明: items.length,
      候補なし: items.filter(({ candidates }) => candidates.length === 0).length,
    }));
  }

  private toItem({ video, candidates, registered }: MissingVideo): RelocateItem {
    const [first] = candidates;
    return {
      key: video.id,
      title: video.name,
      startAt: video.startAt,
      parent: video.parent,
      path: video.path,
      size: video.size,
      candidates,
      registered,
      isRecommended: candidates.length === 1 && first?.reason === 'name' && first.size === video.size,
      state: 'ready',
      message: '',
    };
  }

  /** 1件のパス更新 */
  protected async execute(_job: Job, item: RelocateItem, request: ItemRequest) {
    const candidate = item.candidates[Number(request['candidate'])];
    const video = this.videos.get(item.key);
    if (candidate === undefined || video === undefined) {
      throw new Error('移動先が未選択');
    }
    if (await this.library.exists(item.parent, item.path)) {
      throw new Error('元の場所にファイルが存在');
    }
    const { size } = await stat(this.library.require(candidate.parent, candidate.path));
    this.database.moveVideo(video, candidate.parent, candidate.path, size);
    return { videoId: item.key, message: '更新済み' };
  }
}
