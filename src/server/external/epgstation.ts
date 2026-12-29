import { request, requestJson } from './http.js';

/** 大きなファイルの削除の待ち時間 */
const DELETE_TIMEOUT = 120_000;

/** EPGStation API */
export class EPGStation {
  readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  async version(): Promise<string> {
    return (await requestJson<{ version: string }>(`${this.url}/api/version`)).version;
  }

  /** config.ymlのrecordedの保存先名 */
  async recordedNames(): Promise<string[]> {
    return (await requestJson<{ recorded: string[] }>(`${this.url}/api/config`)).recorded;
  }

  /** 録画ファイルと関連する登録の削除(保護中の場合は例外) */
  async deleteVideo(videoId: number): Promise<void> {
    if (this.url === '') {
      throw new Error('EPGStationのURIが未設定');
    }
    await request(`${this.url}/api/videos/${videoId}`, 'DELETE', DELETE_TIMEOUT);
  }

  /** サムネイル生成の依頼 */
  async requestThumbnail(videoId: number): Promise<void> {
    await request(`${this.url}/api/thumbnails/videos/${videoId}`, 'POST');
  }
}
