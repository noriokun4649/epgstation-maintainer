import { requestJson } from './http.js';

/** Mirakurun API */
export class Mirakurun {
  readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  async version(): Promise<string> {
    return (await requestJson<{ current: string }>(`${this.url}/api/version`)).current;
  }

  /** 使用中のチューナー数 */
  async usingCount(): Promise<number> {
    const tuners = await requestJson<{ isUsing: boolean }[]>(`${this.url}/api/tuners`);
    return tuners.filter((tuner) => tuner.isUsing).length;
  }
}
