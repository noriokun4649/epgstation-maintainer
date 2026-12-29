import type { Job } from '../jobs/jobs.js';
import { findMissing, type MissingVideo, type RegisteredFile } from '../library/missing.js';
import { Feature, type Item } from './feature.js';

interface UnregisterItem extends Item {
  readonly startAt: number;
  readonly parent: string;
  readonly path: string;
  readonly size: number;
  readonly warnings: readonly string[];
  readonly registered: RegisteredFile | null;
  readonly isProtected: boolean;
  readonly isRecommended: boolean;
}

/** ファイルがない録画のデータベースからの削除 */
export class UnregisterFeature extends Feature<UnregisterItem> {
  readonly name = 'unregister';

  /** ファイルがない録画の検索 */
  async scan(job: Job): Promise<string> {
    const videos = this.database.videos();
    const files = await this.library.scan(job);
    for (const parent of new Set(videos.map((video) => video.parent))) {
      await this.library.ensureAvailable(parent);
    }
    const items = findMissing(videos, files).map((entry) => this.toItem(entry));
    return this.store(items, (rest) => ({
      ファイルなし: rest.length,
      うち要確認: rest.filter((item) => !item.isRecommended).length,
    }));
  }

  private toItem({ video, candidates, registered }: MissingVideo): UnregisterItem {
    const warnings: string[] = [];
    const [first] = candidates;
    if (video.isProtected) {
      warnings.push('EPGStationで保護中のため削除不可');
    }
    if (first !== undefined) {
      warnings.push(`移動先の候補あり(「移動の反映」で修正可能): ${first.parent}: ${first.path}`);
    }
    if (!this.library.hasRoot(video.parent)) {
      warnings.push(`保存先 ${video.parent} が未設定のためファイルの有無は未確認`);
    }
    return {
      key: video.id,
      title: video.name,
      startAt: video.startAt,
      parent: video.parent,
      path: video.path,
      size: video.size,
      warnings,
      registered,
      isProtected: video.isProtected !== 0,
      isRecommended: warnings.length === 0,
      state: 'ready',
      message: '',
    };
  }

  /** 1件の削除(直前にファイルの有無を再確認) */
  protected async execute(_job: Job, item: UnregisterItem) {
    await this.library.ensureAvailable(item.parent);
    if (await this.library.exists(item.parent, item.path)) {
      throw new Error('ファイルが存在するため対象外');
    }
    this.database.unregister(item.key, item.parent, item.path);
    return { videoId: item.key, message: 'データベースから削除済み' };
  }
}
