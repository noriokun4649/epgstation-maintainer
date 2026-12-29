import { mkdir, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { backup, DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { ProgramInfo } from '../broadcast/programInfo.js';

const BUSY_TIMEOUT = 10_000;
const MAX_BACKUPS = 10;
const BACKUP_NAME_PATTERN = /^epgstation-.+\.db$/;
/** 1回の処理で全ページを複写するための十分に大きな値 */
const BACKUP_PAGES = 2 ** 30;
const FULL_WIDTH_OFFSET = 0xfee0;
const HALF_WIDTH = new Map([
  ['”', '"'], ['’', "'"], ['‘', '`'], ['￥', '\\'], ['\u3000', ' '], ['〜', '~'],
]);
const REQUIRED_COLUMNS = {
  video_file: ['id', 'parentDirectoryName', 'filePath', 'type', 'name', 'size', 'recordedId'],
  recorded: [
    'id', 'channelId', 'isProtected', 'startAt', 'endAt', 'duration', 'name', 'halfWidthName',
    'description', 'halfWidthDescription', 'extended', 'halfWidthExtended', 'rawExtended',
    'rawHalfWidthExtended', 'genre1', 'subGenre1', 'genre2', 'subGenre2', 'genre3', 'subGenre3',
    'isRecording', 'dropLogFileId',
  ],
  drop_log_file: ['id', 'scramblingCnt'],
  thumbnail: ['id', 'recordedId'],
  recorded_tags_recorded_tag: ['recordedId'],
  channel: ['id', 'name'],
};
const VIDEO_QUERY = `
SELECT v.id, v.parentDirectoryName AS parent, v.filePath AS path, v.size,
       r.name, r.genre1, r.description, r.startAt, r.endAt, r.channelId, r.isRecording, r.isProtected,
       d.id AS dropLogId, d.scramblingCnt AS scramblingCount,
       EXISTS (SELECT 1 FROM thumbnail t WHERE t.recordedId = v.recordedId) AS hasThumbnail
FROM video_file v
JOIN recorded r ON r.id = v.recordedId
LEFT JOIN drop_log_file d ON d.id = r.dropLogFileId`;

export interface Video {
  readonly id: number;
  readonly parent: string;
  readonly path: string;
  readonly size: number;
  readonly name: string;
  readonly genre1: number | null;
  readonly description: string | null;
  readonly startAt: number;
  readonly endAt: number;
  readonly channelId: number;
  readonly isRecording: number;
  readonly isProtected: number;
  readonly dropLogId: number | null;
  readonly scramblingCount: number | null;
  readonly hasThumbnail: number;
}

export interface Channel {
  readonly id: number;
  readonly name: string;
}

/** 登録に必要な値が揃った番組情報 */
interface CompleteProgram extends ProgramInfo {
  channelId: number;
  startAt: number;
  endAt: number;
}

/** EPGStationの検索用半角文字列と同じ変換 */
function toHalf(text: string): string {
  return text
    .replace(/[！-～]/g, (char) => String.fromCharCode(char.charCodeAt(0) - FULL_WIDTH_OFFSET))
    .replace(/[”’‘￥\u3000〜]/g, (char) => HALF_WIDTH.get(char) ?? char);
}

/** 番組情報の文字列の列 */
interface TextColumns {
  readonly name: string;
  readonly halfWidthName: string;
  readonly description: string | null;
  readonly halfWidthDescription: string | null;
  readonly extended: string | null;
  readonly halfWidthExtended: string | null;
  readonly rawExtended: string | null;
  readonly rawHalfWidthExtended: string | null;
}

/** 番組情報からDBの文字列の列への変換 */
function toTextColumns(program: Pick<ProgramInfo, 'name' | 'description' | 'extended'>): TextColumns {
  const items = Object.entries(program.extended);
  const columns: TextColumns = {
    name: program.name,
    halfWidthName: toHalf(program.name),
    description: program.description || null,
    halfWidthDescription: toHalf(program.description) || null,
    extended: null,
    halfWidthExtended: null,
    rawExtended: null,
    rawHalfWidthExtended: null,
  };
  if (items.length === 0) {
    return columns;
  }
  const extended = items.map(([key, value]) => `◇${key}\n${value}`).join('\n');
  const halfItems = items.map(([key, value]) => [toHalf(key), toHalf(value)]);
  return {
    ...columns,
    extended,
    halfWidthExtended: toHalf(extended),
    rawExtended: JSON.stringify(program.extended),
    rawHalfWidthExtended: JSON.stringify(Object.fromEntries(halfItems)),
  };
}

export class Database {
  private readonly file: string;
  private readonly backupDirectory: string;

  constructor(file: string, backupDirectory: string) {
    this.file = file;
    this.backupDirectory = backupDirectory;
  }

  /** 必要な列の確認 */
  checkSchema(): void {
    for (const [table, required] of Object.entries(REQUIRED_COLUMNS)) {
      const columns = new Set(this.select<{ name: string }>(`PRAGMA table_info(${table})`).map((row) => row.name));
      const missing = required.filter((name) => !columns.has(name));
      if (missing.length > 0) {
        throw new Error(`未対応のデータベース: ${table} の ${missing.join(', ')} なし`);
      }
    }
  }

  /** 書き込み前のバックアップ */
  async backup(): Promise<void> {
    await mkdir(this.backupDirectory, { recursive: true });
    const stamp = new Date().toISOString().replace(/[^\dT]/g, '');
    const source = this.connect();
    try {
      await backup(source, path.join(this.backupDirectory, `epgstation-${stamp}.db`), { rate: BACKUP_PAGES });
    } finally {
      source.close();
    }
    const names = (await readdir(this.backupDirectory)).filter((name) => BACKUP_NAME_PATTERN.test(name)).sort();
    for (const name of names.slice(0, -MAX_BACKUPS)) {
      await unlink(path.join(this.backupDirectory, name));
    }
  }

  videos(): Video[] {
    return this.select<Video>(VIDEO_QUERY);
  }

  video(id: number): Video | undefined {
    return this.select<Video>(`${VIDEO_QUERY} WHERE v.id = ?`, id)[0];
  }

  channels(): Channel[] {
    return this.select<Channel>('SELECT id, name FROM channel ORDER BY id');
  }

  recordingCount(): number {
    return this.select<{ count: number }>('SELECT COUNT(*) AS count FROM recorded WHERE isRecording = 1')[0]?.count ?? 0;
  }

  /** パスの更新(登録内容の変化や重複がある場合は例外) */
  moveVideo(video: Video, parent: string, file: string, size: number): void {
    this.transaction((connection) => {
      this.ensureUnregistered(connection, parent, file);
      const { changes } = connection.prepare(
        `UPDATE video_file SET parentDirectoryName = ?, filePath = ?, size = ?
         WHERE id = ? AND parentDirectoryName = ? AND filePath = ?`,
      ).run(parent, file, size, video.id, video.parent, video.path);
      if (changes !== 1) {
        throw new Error('検索後に登録内容が変化');
      }
    });
  }

  /** スクランブル数とサイズの更新 */
  updateDescrambled(video: Video, scrambled: number, size: number): void {
    this.transaction((connection) => {
      const { changes } = connection.prepare('UPDATE video_file SET size = ? WHERE id = ?').run(size, video.id);
      if (changes !== 1) {
        throw new Error('録画の登録が削除済み');
      }
      if (video.dropLogId !== null) {
        connection.prepare('UPDATE drop_log_file SET scramblingCnt = ? WHERE id = ?').run(scrambled, video.dropLogId);
      }
    });
  }

  /** 録画済みと動画ファイルの新規登録(戻り値は動画ファイルID) */
  register(program: CompleteProgram, parent: string, file: string, size: number): number {
    const values: Record<string, SQLInputValue> = {
      channelId: program.channelId,
      isProtected: 0,
      startAt: program.startAt,
      endAt: program.endAt,
      duration: program.endAt - program.startAt,
      isRecording: 0,
    };
    Object.assign(values, toTextColumns(program));
    program.genres.forEach(([genre, subGenre], index) => {
      values[`genre${index + 1}`] = genre;
      values[`subGenre${index + 1}`] = subGenre;
    });

    const columns = Object.keys(values);
    const marks = columns.map(() => '?').join(', ');
    return this.transaction((connection) => {
      this.ensureUnregistered(connection, parent, file);
      const recorded = connection.prepare(`INSERT INTO recorded (${columns.join(', ')}) VALUES (${marks})`)
        .run(...Object.values(values));
      const video = connection.prepare(
        `INSERT INTO video_file (parentDirectoryName, filePath, type, name, size, recordedId)
         VALUES (?, ?, 'ts', 'TS', ?, ?)`,
      ).run(parent, file, size, recorded.lastInsertRowid);
      return Number(video.lastInsertRowid);
    });
  }

  /** 動画ファイルの登録の削除(最後の1件では録画済みも削除) */
  unregister(id: number, parent: string, file: string): void {
    this.transaction((connection) => {
      const row = connection.prepare(
        `SELECT v.recordedId, r.dropLogFileId FROM video_file v JOIN recorded r ON r.id = v.recordedId
         WHERE v.id = ? AND v.parentDirectoryName = ? AND v.filePath = ? AND r.isRecording = 0 AND r.isProtected = 0`,
      ).get(id, parent, file);
      if (row === undefined) {
        throw new Error('検索後の登録内容の変化または保護中');
      }
      const { recordedId = null, dropLogFileId = null } = row;
      connection.prepare('DELETE FROM video_file WHERE id = ?').run(id);
      if (connection.prepare('SELECT 1 FROM video_file WHERE recordedId = ?').get(recordedId) !== undefined) {
        return;
      }
      connection.prepare('DELETE FROM thumbnail WHERE recordedId = ?').run(recordedId);
      connection.prepare('DELETE FROM recorded_tags_recorded_tag WHERE recordedId = ?').run(recordedId);
      connection.prepare('DELETE FROM recorded WHERE id = ?').run(recordedId);
      connection.prepare('DELETE FROM drop_log_file WHERE id = ?').run(dropLogFileId);
    });
  }

  private connect(): DatabaseSync {
    return new DatabaseSync(this.file, { timeout: BUSY_TIMEOUT, enableForeignKeyConstraints: true });
  }

  private select<Row>(query: string, ...parameters: SQLInputValue[]): Row[] {
    const connection = this.connect();
    try {
      return connection.prepare(query).all(...parameters) as Row[];
    } finally {
      connection.close();
    }
  }

  private transaction<Result>(action: (connection: DatabaseSync) => Result): Result {
    const connection = this.connect();
    try {
      connection.exec('BEGIN IMMEDIATE');
      try {
        const result = action(connection);
        connection.exec('COMMIT');
        return result;
      } catch (error) {
        if (connection.isTransaction) {
          connection.exec('ROLLBACK');
        }
        throw error;
      }
    } finally {
      connection.close();
    }
  }

  private ensureUnregistered(connection: DatabaseSync, parent: string, file: string): void {
    const row = connection.prepare('SELECT 1 FROM video_file WHERE parentDirectoryName = ? AND filePath = ?')
      .get(parent, file);
    if (row !== undefined) {
      throw new Error('同じファイルが登録済み');
    }
  }
}
