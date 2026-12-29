import { chmod, chown, mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Video } from '../database/database.js';
import type { Job } from '../jobs/jobs.js';
import { isRecent, locationKey, type MediaFile } from '../library/library.js';
import { Feature, type Item, type ItemRequest } from './feature.js';
import { matchFolder, parseSeries, seriesKey, toFolderName } from './series.js';

const MIN_SERIES_COUNT = 2;
/** 録画ファイル名に続く付属ファイルの拡張子 */
const SIDECAR_EXTENSIONS = ['.err', '.program.txt'];
/** ドラマとアニメのジャンル番号 */
const SERIES_GENRES = [3, 7];

interface OrganizeItem extends Item {
  readonly startAt: number;
  readonly parent: string;
  readonly path: string;
  readonly size: number;
  readonly folder: string;
  readonly isExisting: boolean;
  /** 同じフォルダーに移動する録画の件数 */
  readonly count: number;
  readonly warnings: readonly string[];
  readonly isRecommended: boolean;
}

interface Target {
  readonly video: Video;
  readonly file: MediaFile;
}

interface Destination {
  readonly folder: string;
  readonly isExisting: boolean;
  readonly warnings: readonly string[];
}

const isSeriesGenre = (video: Video): boolean => video.genre1 !== null && SERIES_GENRES.includes(video.genre1);

/** 保存先直下のフォルダー名(更新の新しい順) */
function listFolders(files: readonly MediaFile[], parent: string): string[] {
  const modified = new Map<string, number>();
  for (const file of files) {
    const [folder = ''] = file.path.split('/');
    if (file.parent === parent && file.path.includes('/')) {
      modified.set(folder, Math.max(modified.get(folder) ?? 0, file.modifiedAt));
    }
  }
  return [...modified].sort(([, left], [, right]) => right - left).map(([folder]) => folder);
}

/** 新しいフォルダーを作る対象のシリーズ名 */
function findNewSeries(videos: readonly Video[]): Map<string, { title: string; isRecommended: boolean }> {
  const groups = Map.groupBy(videos, (video) => seriesKey(parseSeries(video.name).title));
  const result = new Map<string, { title: string; isRecommended: boolean }>();
  for (const [key, group] of groups) {
    const [first] = group;
    const isNumbered = group.some((video) => parseSeries(video.name).hasEpisode);
    const isDrama = group.some(isSeriesGenre);
    const isGroup = group.length >= MIN_SERIES_COUNT;
    if (first !== undefined && key !== '' && (isGroup || (isNumbered && isDrama))) {
      const title = toFolderName(parseSeries(first.name).title);
      result.set(key, { title, isRecommended: isGroup && isNumbered && isDrama });
    }
  }
  return result;
}

/** 保存先の直下にあるシリーズ物のフォルダーへの移動 */
export class OrganizeFeature extends Feature<OrganizeItem> {
  readonly name = 'organize';
  private targets = new Map<number, Target>();

  async scan(job: Job): Promise<string> {
    const videos = this.database.videos();
    const files = await this.library.scan(job);
    const fileByLocation = new Map(files.map((file) => [locationKey(file.parent, file.path), file]));
    const videosByLocation = Map.groupBy(videos, (video) => locationKey(video.parent, video.path));
    const targets: Target[] = [];
    for (const [key, [video, ...others]] of videosByLocation) {
      const file = fileByLocation.get(key);
      if (video === undefined || file === undefined || others.length > 0 || file.path.includes('/')) {
        continue;
      }
      if (!video.isRecording && !isRecent(file.modifiedAt)) {
        targets.push({ video, file });
      }
    }

    const items: OrganizeItem[] = [];
    for (const [parent, group] of Map.groupBy(targets, ({ video }) => video.parent)) {
      items.push(...this.assign(group, listFolders(files, parent)));
    }
    items.sort((left, right) => left.folder.localeCompare(right.folder, 'ja') || left.startAt - right.startAt);
    this.targets = new Map(targets.map((target) => [target.video.id, target]));
    const excluded = targets.length - items.length;
    return this.store(items, (rest) => ({
      直下の録画: rest.length + excluded,
      シリーズ物: rest.length,
      対象外: excluded,
    }));
  }

  /** 移動先のフォルダーの割り当て */
  private assign(targets: readonly Target[], folders: readonly string[]): OrganizeItem[] {
    const matches = new Map(targets.map(({ video }) => [video.id, matchFolder(video.name, folders)]));
    const series = findNewSeries(targets.map(({ video }) => video).filter((video) => !matches.get(video.id)));
    const titles = [...series.values()].filter((entry) => entry.isRecommended).map((entry) => entry.title);

    const destinations = new Map<Target, Destination>();
    for (const target of targets) {
      const destination = this.findDestination(target.video, matches.get(target.video.id) ?? null, series, titles);
      if (destination !== null) {
        destinations.set(target, destination);
      }
    }
    const counts = Map.groupBy(destinations.values(), ({ folder }) => folder);
    return [...destinations].map(([{ video, file }, { folder, isExisting, warnings }]) => ({
      key: video.id,
      title: video.name,
      startAt: video.startAt,
      parent: video.parent,
      path: video.path,
      size: file.size,
      folder,
      isExisting,
      count: counts.get(folder)?.length ?? 0,
      warnings,
      isRecommended: warnings.length === 0,
      state: 'ready',
      message: '',
    }));
  }

  private findDestination(
    video: Video, match: ReturnType<typeof matchFolder>, series: ReturnType<typeof findNewSeries>, titles: readonly string[],
  ): Destination | null {
    if (match !== null) {
      const warnings: string[] = [];
      if (!match.isPrefix) {
        warnings.push('番組名の途中での一致');
      }
      return { folder: match.folder, isExisting: true, warnings };
    }
    const entry = series.get(seriesKey(parseSeries(video.name).title));
    if (entry?.isRecommended) {
      return { folder: entry.title, isExisting: false, warnings: [] };
    }
    const related = matchFolder(video.name, titles);
    if (related !== null) {
      return { folder: related.folder, isExisting: false, warnings: ['シリーズの関連番組の可能性'] };
    }
    if (entry === undefined || entry.title === '') {
      return null;
    }
    return { folder: entry.title, isExisting: false, warnings: ['シリーズ物の判定が不確実'] };
  }

  /** 付属ファイルを含む1件の移動とパスの更新(失敗時は元の場所に復元) */
  protected async execute(_job: Job, item: OrganizeItem, request: ItemRequest) {
    const target = this.targets.get(item.key);
    const folder = String(request['folder'] ?? '').trim();
    if (target === undefined) {
      throw new Error('検索結果が古いため再検索が必要');
    }
    if (folder === '' || toFolderName(folder) !== folder) {
      throw new Error('フォルダー名が空または使用不可の文字を含む');
    }
    const destination = `${folder}/${item.path}`;
    const source = this.library.require(item.parent, item.path);
    const full = this.library.require(item.parent, destination);
    const before = await stat(source);
    if (before.size !== target.file.size || before.mtimeMs !== target.file.modifiedAt) {
      throw new Error('検索後にファイルが変化');
    }
    await this.prepareFolder(path.dirname(full));
    const extensions = ['', ...await this.findSidecars(item)];
    for (const extension of extensions) {
      if (await this.library.exists(item.parent, destination + extension)) {
        throw new Error(`移動先に同名のファイルが存在: ${destination}${extension}`);
      }
    }
    const moved: string[] = [];
    try {
      for (const extension of extensions) {
        await rename(source + extension, full + extension);
        moved.push(extension);
      }
      this.database.moveVideo(target.video, item.parent, destination, before.size);
    } catch (error) {
      for (const extension of moved) {
        await rename(full + extension, source + extension);
      }
      throw error;
    }
    return { videoId: item.key, message: `移動済み: ${folder} (付属ファイル ${extensions.length - 1}件)` };
  }

  /** 存在する付属ファイルの拡張子 */
  private async findSidecars(item: OrganizeItem): Promise<string[]> {
    const found: string[] = [];
    for (const extension of SIDECAR_EXTENSIONS) {
      if (await this.library.exists(item.parent, item.path + extension)) {
        found.push(extension);
      }
    }
    return found;
  }

  /** フォルダーの作成(所有者と権限は保存先と同一) */
  private async prepareFolder(folder: string): Promise<void> {
    const created = await mkdir(folder, { recursive: true });
    if (created === undefined) {
      return;
    }
    const { uid, gid, mode } = await stat(path.dirname(folder));
    await chown(folder, uid, gid).catch(() => undefined);
    await chmod(folder, mode).catch(() => undefined);
  }
}
