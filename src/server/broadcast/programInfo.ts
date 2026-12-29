import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { decodeArib } from './aribText.js';
import { measureDuration, readDateTime, readTime } from './clock.js';
import { iteratePackets, readAt, SectionReader } from './tsFile.js';

const PID_PAT = 0x0000;
const PID_SDT = 0x0011;
const PID_EIT = 0x0012;
const TABLE_PAT = 0x00;
const TABLE_SDT = 0x42;
const TABLE_EIT_PRESENT = 0x4e;
const CRC_SIZE = 4;
const PAT_LOOP_OFFSET = 8;
const PAT_ENTRY_SIZE = 4;
const SDT_NETWORK_OFFSET = 8;
const EIT_SERVICE_OFFSET = 3;
const SECTION_NUMBER_OFFSET = 6;
const EIT_EVENT_OFFSET = 14;

const EVENT_START_OFFSET = 2;
const EVENT_DURATION_OFFSET = 7;
const EVENT_LENGTH_OFFSET = 10;
const EVENT_HEADER_SIZE = 12;
const EVENT_LENGTH_MASK = 0x0fff;
const DESCRIPTOR_HEADER_SIZE = 2;
const SHORT_EVENT = 0x4d;
const SHORT_NAME_OFFSET = 3;
const EXTENDED_EVENT = 0x4e;
const EXTENDED_LENGTH_OFFSET = 4;
const CONTENT = 0x54;
const CONTENT_ENTRY_SIZE = 2;
const NIBBLE_BITS = 4;
const NIBBLE_MASK = 0x0f;

const CHANNEL_ID_BASE = 100_000;
const MAX_GENRES = 3;
const READ_SIZE = 4_000_000;
const MAX_READS = 6;
/** 番組の途中を優先した読み取り開始位置 */
const READ_POSITIONS = [0.5, 0];
const MAX_NAME_TIME_GAP = 600_000;
const FILE_NAME_PATTERN = /^(\d{4})年(\d{2})月(\d{2})日(\d{2})時(\d{2})分(\d{2})秒-(.+)$/;

export interface ProgramInfo {
  name: string;
  channelId: number | null;
  startAt: number | null;
  endAt: number | null;
  description: string;
  extended: Record<string, string>;
  genres: [genre: number, subGenre: number][];
  /** 開始と終了がTSの番組情報に基づく場合はtrue */
  isScheduled: boolean;
  warnings: string[];
}

interface ProgramEvent {
  startAt: number | null;
  duration: number | null;
  name: string;
  description: string;
  items: { name: Buffer; text: Buffer }[];
  genres: [number, number][];
}

/** ファイル名からの番組名と開始時刻 */
export function parseFileName(file: string): { name: string; startAt: number | null } {
  const stem = path.parse(file).name;
  const match = FILE_NAME_PATTERN.exec(stem);
  if (match === null) {
    return { name: stem, startAt: null };
  }
  const [, year, month, day, hour, minute, second, name = stem] = match;
  const time = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}+09:00`);
  if (Number.isNaN(time)) {
    return { name: stem, startAt: null };
  }
  return { name, startAt: time };
}

/** 長さ1バイトに続くデータ */
function readBlock(data: Buffer, offset: number): Buffer {
  return data.subarray(offset + 1, offset + 1 + data.readUInt8(offset));
}

function* iterateDescriptors(data: Buffer): Generator<{ tag: number; body: Buffer }> {
  let position = 0;
  while (position + DESCRIPTOR_HEADER_SIZE <= data.length) {
    const body = readBlock(data, position + 1);
    yield { tag: data.readUInt8(position), body };
    position += DESCRIPTOR_HEADER_SIZE + body.length;
  }
}

/** 拡張形式イベント記述子の項目の収集 */
function collectExtended(body: Buffer, items: ProgramEvent['items']): void {
  const block = readBlock(body, EXTENDED_LENGTH_OFFSET);
  let position = 0;
  while (position < block.length) {
    const name = readBlock(block, position);
    position += 1 + name.length;
    const text = readBlock(block, position);
    position += 1 + text.length;
    const last = items.at(-1);
    if (name.length > 0 || last === undefined) {
      items.push({ name, text });
    } else {
      last.text = Buffer.concat([last.text, text]);
    }
  }
}

/** 現在番組(イベントなしの場合はnull) */
function parseEvent(section: Buffer): ProgramEvent | null {
  const data = section.subarray(EIT_EVENT_OFFSET, -CRC_SIZE);
  if (data.length < EVENT_HEADER_SIZE) {
    return null;
  }
  const event: ProgramEvent = {
    startAt: readDateTime(data.subarray(EVENT_START_OFFSET)),
    duration: readTime(data.subarray(EVENT_DURATION_OFFSET)),
    name: '',
    description: '',
    items: [],
    genres: [],
  };
  const length = data.readUInt16BE(EVENT_LENGTH_OFFSET) & EVENT_LENGTH_MASK;
  for (const { tag, body } of iterateDescriptors(data.subarray(EVENT_HEADER_SIZE, EVENT_HEADER_SIZE + length))) {
    if (tag === SHORT_EVENT) {
      const name = readBlock(body, SHORT_NAME_OFFSET);
      event.name = decodeArib(name);
      event.description = decodeArib(readBlock(body, SHORT_NAME_OFFSET + 1 + name.length));
    } else if (tag === EXTENDED_EVENT) {
      collectExtended(body, event.items);
    } else if (tag === CONTENT) {
      for (let index = 0; index < body.length; index += CONTENT_ENTRY_SIZE) {
        const value = body.readUInt8(index);
        event.genres.push([value >> NIBBLE_BITS, value & NIBBLE_MASK]);
      }
    }
  }
  return event;
}

/** PAT、SDT、EITの収集 */
class TableCollector {
  services: number[] = [];
  networkId: number | null = null;
  readonly events = new Map<number, ProgramEvent>();
  private readonly readers = new Map([PID_PAT, PID_SDT, PID_EIT].map((pid) => [pid, new SectionReader()]));

  get isComplete(): boolean {
    return this.networkId !== null && this.services.some((service) => this.events.has(service));
  }

  /** 必要な情報が揃うまでの指定位置からの読み取り */
  async collect(file: string, start: number): Promise<void> {
    await using handle = await open(file);
    for (let count = 0; count < MAX_READS && !this.isComplete; count += 1) {
      const data = await readAt(handle, start + count * READ_SIZE, READ_SIZE);
      if (data.length === 0) {
        return;
      }
      for (const packet of iteratePackets(data)) {
        for (const section of this.readers.get(packet.pid)?.feed(packet) ?? []) {
          this.handle(packet.pid, section);
        }
      }
    }
  }

  private handle(pid: number, section: Buffer): void {
    const table = section[0];
    if (pid === PID_PAT && table === TABLE_PAT) {
      const loop = section.subarray(PAT_LOOP_OFFSET, -CRC_SIZE);
      this.services = [];
      for (let offset = 0; offset < loop.length; offset += PAT_ENTRY_SIZE) {
        const service = loop.readUInt16BE(offset);
        if (service !== 0) {
          this.services.push(service);
        }
      }
    } else if (pid === PID_SDT && table === TABLE_SDT) {
      this.networkId = section.readUInt16BE(SDT_NETWORK_OFFSET);
    } else if (pid === PID_EIT && table === TABLE_EIT_PRESENT && section[SECTION_NUMBER_OFFSET] === 0) {
      const service = section.readUInt16BE(EIT_SERVICE_OFFSET);
      const event = parseEvent(section);
      if (event !== null && !this.events.has(service)) {
        this.events.set(service, event);
      }
    }
  }
}

function applyEvent(info: ProgramInfo, event: ProgramEvent, fileStartAt: number | null): void {
  info.name = event.name || info.name;
  info.description = event.description;
  info.extended = Object.fromEntries(event.items.map((item) => [decodeArib(item.name), decodeArib(item.text)]));
  info.genres = event.genres.slice(0, MAX_GENRES);
  if (event.startAt === null) {
    return;
  }
  info.startAt = event.startAt;
  if (event.duration) {
    info.endAt = event.startAt + event.duration;
    info.isScheduled = true;
  }
  if (fileStartAt !== null && Math.abs(fileStartAt - event.startAt) > MAX_NAME_TIME_GAP) {
    info.warnings.push('ファイル名と放送時刻の不一致');
  }
}

/** EITで決まらない時刻の補完 */
async function fillTime(file: string, info: ProgramInfo): Promise<void> {
  const duration = await measureDuration(file);
  if (duration === null) {
    info.warnings.push('長さ不明');
    return;
  }
  if (info.startAt === null) {
    info.startAt = Math.floor((await stat(file)).mtimeMs) - duration;
    info.warnings.push('開始時刻は更新日時からの推定');
  }
  info.endAt = info.startAt + duration;
}

async function collectTables(file: string): Promise<TableCollector> {
  const { size } = await stat(file);
  const collector = new TableCollector();
  for (const position of READ_POSITIONS) {
    await collector.collect(file, Math.floor(size * position));
  }
  return collector;
}

/** 番組情報のあるサービスを優先 */
function findService(services: readonly number[], events: ReadonlyMap<number, ProgramEvent>): number | undefined {
  return services.find((id) => events.has(id)) ?? services[0];
}

/** TS内の現在番組(該当なしの場合はnull) */
export async function readProgramEvent(file: string): Promise<ProgramEvent | null> {
  const { services, events } = await collectTables(file);
  return events.get(findService(services, events) ?? 0) ?? null;
}

/** 録画ファイルの番組情報 */
export async function analyzeProgram(file: string): Promise<ProgramInfo> {
  const { name, startAt } = parseFileName(file);
  const info: ProgramInfo = {
    name, startAt, endAt: null, channelId: null, description: '', extended: {}, genres: [], isScheduled: false, warnings: [],
  };
  const { services, networkId, events } = await collectTables(file);
  const service = findService(services, events);
  if (networkId === null || service === undefined) {
    info.warnings.push('チャンネル不明');
  } else {
    info.channelId = networkId * CHANNEL_ID_BASE + service;
    if (services.length > 1) {
      info.warnings.push('複数サービスを含むTS');
    }
    const event = events.get(service);
    if (event !== undefined) {
      applyEvent(info, event, startAt);
    }
  }
  if (info.startAt === null || info.endAt === null) {
    await fillTime(file, info);
  }
  return info;
}
