import { errorMessage, RequestError } from '../common/errors.js';
import type { Config } from '../config/config.js';
import {
  DEFAULT_SETTINGS, loadSettings, parseSettings, parseUrl, saveSettings, type Settings,
} from '../config/settings.js';
import { EPGStation } from '../external/epgstation.js';
import { Mirakurun } from '../external/mirakurun.js';
import { JobBusyError, JobRunner, type JobAction } from '../jobs/jobs.js';
import { Workspace } from './workspace.js';

type Body = Record<string, unknown>;

/** 存在しないAPI */
export class NotFoundError extends Error {}

/** 接続先のバージョンまたは失敗の理由 */
async function checkConnection(url: string, version: () => Promise<string>): Promise<object> {
  if (url === '') {
    return { isConnected: false, message: '未設定' };
  }
  try {
    return { isConnected: true, message: `バージョン ${await version()}` };
  } catch (error) {
    return { isConnected: false, message: `接続失敗: ${errorMessage(error)}` };
  }
}

/** 画面からの要求の処理 */
export class Application {
  readonly runner = new JobRunner();
  private readonly config: Config;
  private settings: Settings = DEFAULT_SETTINGS;
  private workspace: Workspace | null = null;
  private problem: string | null = '初期設定が未完了';

  constructor(config: Config) {
    this.config = config;
  }

  /** 保存済みの設定の適用(失敗時も設定画面は使用可能) */
  async initialize(): Promise<void> {
    try {
      const settings = await loadSettings(this.config.settingsFile);
      if (settings !== null) {
        this.settings = settings;
        this.workspace = await Workspace.open(this.config, settings);
        this.problem = null;
      }
    } catch (error) {
      this.problem = errorMessage(error);
      console.error(`設定の適用失敗: ${this.problem}`);
    }
  }

  async get(path: string): Promise<object> {
    switch (path) {
      case '/api/status':
        return {
          version: this.config.version,
          job: this.runner.current,
          problem: this.problem,
          recordingCount: this.workspace?.database.recordingCount() ?? 0,
        };
      case '/api/settings':
        return this.settings;
      case '/api/channels':
        return { channels: this.requireWorkspace().database.channels() };
      case '/api/tuners':
        return { usingCount: await this.usingTunerCount() };
      default:
        return this.feature(path.replace('/api/', ''));
    }
  }

  async post(path: string, body: Body): Promise<object> {
    if (path === '/api/job/cancel') {
      this.runner.current?.cancel();
      return {};
    }
    if (path === '/api/settings') {
      return this.updateSettings(body);
    }
    if (path === '/api/settings/check') {
      return this.checkConnections(body);
    }
    const [name = '', action = ''] = path.replace('/api/', '').split('/');
    const execute = this.createAction(name, action, body);
    return { job: this.runner.start(name, action, execute) };
  }

  private createAction(name: string, action: string, body: Body): JobAction {
    const feature = this.feature(name);
    const requests = body['items'];
    if (action === 'scan') {
      return (job) => feature.scan(job);
    }
    if (action === 'run') {
      feature.select(requests);
      const wantsThumbnail = body['thumbnail'] === true && this.settings.epgstationUrl !== '';
      return async (job) => {
        try {
          return await feature.run(job, requests, wantsThumbnail);
        } finally {
          this.discardOutdated();
        }
      };
    }
    const { register } = this.requireWorkspace();
    if (action === 'analyze' && feature === register) {
      register.select(requests);
      return (job) => register.analyze(job, requests);
    }
    throw new NotFoundError('存在しないAPI');
  }

  private feature(name: string) {
    const feature = this.requireWorkspace().features.find((candidate) => candidate.name === name);
    if (feature === undefined) {
      throw new NotFoundError('存在しないAPI');
    }
    return feature;
  }

  /** 処理後の全機能の検索結果の更新 */
  private discardOutdated(): void {
    const { database, features } = this.requireWorkspace();
    const videos = new Map(database.videos().map((video) => [video.id, video]));
    for (const feature of features) {
      feature.discardOutdated(videos);
    }
  }

  private requireWorkspace(): Workspace {
    if (this.workspace === null) {
      throw new RequestError(this.problem ?? '初期設定が未完了');
    }
    return this.workspace;
  }

  /** 確認に合格した設定だけの保存と適用 */
  private async updateSettings(body: Body): Promise<Settings> {
    const settings = parseSettings(body);
    const workspace = await Workspace.open(this.config, settings);
    if (this.runner.current?.state === 'running') {
      throw new JobBusyError('処理の実行中は設定の変更不可');
    }
    await saveSettings(this.config.settingsFile, settings);
    this.settings = settings;
    this.workspace = workspace;
    this.problem = null;
    return settings;
  }

  private async checkConnections(body: Body): Promise<object> {
    const epgstation = new EPGStation(parseUrl(body['epgstationUrl'], 'EPGStationのURI'));
    const mirakurun = new Mirakurun(parseUrl(body['mirakurunUrl'], 'MirakurunのURI'));
    const [epgstationResult, mirakurunResult, recordedNames] = await Promise.all([
      checkConnection(epgstation.url, () => epgstation.version()),
      checkConnection(mirakurun.url, () => mirakurun.version()),
      epgstation.recordedNames().catch(() => []),
    ]);
    return { epgstation: epgstationResult, mirakurun: mirakurunResult, recordedNames };
  }

  /** 使用中のチューナー数(不明の場合はnull) */
  private async usingTunerCount(): Promise<number | null> {
    try {
      return await this.requireWorkspace().mirakurun.usingCount();
    } catch {
      return null;
    }
  }
}
