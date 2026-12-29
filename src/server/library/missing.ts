import path from 'node:path';
import type { Video } from '../database/database.js';
import { baseName, locationKey, type MediaFile } from './library.js';

export interface Candidate {
  readonly parent: string;
  readonly path: string;
  readonly size: number;
  readonly reason: 'name' | 'size';
}

/** 別の録画に登録済みの同名ファイル */
export interface RegisteredFile {
  readonly videoId: number;
  readonly parent: string;
  readonly path: string;
  readonly size: number;
}

/** 登録パスにファイルがない録画と移動先の候補 */
export interface MissingVideo {
  readonly video: Video;
  readonly candidates: readonly Candidate[];
  readonly registered: RegisteredFile | null;
}

const extension = (name: string): string => path.extname(name).toLowerCase();

function toCandidate(file: MediaFile, reason: Candidate['reason']): Candidate {
  return { parent: file.parent, path: file.path, size: file.size, reason };
}

/** 新しい順の一覧(候補は同名を優先し該当なしの場合は同サイズかつ同じ拡張子) */
export function findMissing(videos: readonly Video[], files: readonly MediaFile[]): MissingVideo[] {
  const existing = new Set(files.map((file) => locationKey(file.parent, file.path)));
  const registered = new Map(videos.map((video) => [locationKey(video.parent, video.path), video.id]));
  const unregistered = files.filter((file) => !registered.has(locationKey(file.parent, file.path)));
  const byName = Map.groupBy(unregistered, (file) => file.name.normalize('NFC'));
  const bySize = Map.groupBy(unregistered.filter((file) => file.size > 0), (file) => file.size);

  const findCandidates = (video: Video): Candidate[] => {
    const name = baseName(video.path).normalize('NFC');
    const sameName = byName.get(name);
    if (sameName !== undefined) {
      return sameName.map((file) => toCandidate(file, 'name'));
    }
    return (bySize.get(video.size) ?? [])
      .filter((file) => extension(file.name) === extension(name))
      .map((file) => toCandidate(file, 'size'));
  };
  const registeredByName = new Map<string, RegisteredFile>();
  for (const { parent, path: file, name, size } of files) {
    const videoId = registered.get(locationKey(parent, file));
    if (videoId !== undefined) {
      registeredByName.set(name.normalize('NFC'), { videoId, parent, path: file, size });
    }
  }
  return videos
    .filter((video) => !video.isRecording && !existing.has(locationKey(video.parent, video.path)))
    .map((video) => ({
      video,
      candidates: findCandidates(video),
      registered: registeredByName.get(baseName(video.path).normalize('NFC')) ?? null,
    }))
    .sort((left, right) => right.video.startAt - left.video.startAt);
}
