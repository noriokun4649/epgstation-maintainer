import { stat } from 'node:fs/promises';
import { errorMessage, RequestError } from '../common/errors.js';
import type { Config } from '../config/config.js';
import type { Settings } from '../config/settings.js';
import { Database } from '../database/database.js';
import { EPGStation } from '../external/epgstation.js';
import { Mirakurun } from '../external/mirakurun.js';
import { DescrambleFeature } from '../features/descramble.js';
import { IncompleteFeature } from '../features/incomplete.js';
import { OrganizeFeature } from '../features/organize.js';
import { RegisterFeature } from '../features/register.js';
import { RelocateFeature } from '../features/relocate.js';
import { UnregisterFeature } from '../features/unregister.js';
import { Library } from '../library/library.js';

/** 設定に基づくDB、保存先、各機能の組 */
export class Workspace {
  readonly database: Database;
  readonly mirakurun: Mirakurun;
  readonly relocate: RelocateFeature;
  readonly descramble: DescrambleFeature;
  readonly register: RegisterFeature;
  readonly unregister: UnregisterFeature;
  readonly incomplete: IncompleteFeature;
  readonly organize: OrganizeFeature;

  private constructor(config: Config, settings: Settings) {
    const library = new Library(new Map(settings.recorded.map((root) => [root.name, root.path])));
    const epgstation = new EPGStation(settings.epgstationUrl);
    this.database = new Database(settings.databasePath, config.backupDirectory);
    this.mirakurun = new Mirakurun(settings.mirakurunUrl);
    this.relocate = new RelocateFeature(this.database, library, epgstation);
    this.descramble = new DescrambleFeature(this.database, library, epgstation, config.descrambleCommand);
    this.register = new RegisterFeature(this.database, library, epgstation);
    this.unregister = new UnregisterFeature(this.database, library, epgstation);
    this.incomplete = new IncompleteFeature(this.database, library, epgstation);
    this.organize = new OrganizeFeature(this.database, library, epgstation);
  }

  get features() {
    return [this.relocate, this.organize, this.descramble, this.register, this.unregister, this.incomplete];
  }

  /** ファイルとDBの確認後の生成 */
  static async open(config: Config, settings: Settings): Promise<Workspace> {
    const file = await stat(settings.databasePath).catch(() => null);
    if (!file?.isFile()) {
      throw new RequestError(`データベースなし: ${settings.databasePath}`);
    }
    for (const root of settings.recorded) {
      const folder = await stat(root.path).catch(() => null);
      if (!folder?.isDirectory()) {
        throw new RequestError(`保存先のフォルダーなし: ${root.name} (${root.path})`);
      }
    }
    const workspace = new Workspace(config, settings);
    try {
      workspace.database.checkSchema();
    } catch (error) {
      throw new RequestError(`データベースを開けない: ${errorMessage(error)}`);
    }
    return workspace;
  }
}
