import { open, stat } from 'node:fs/promises';
import { iteratePackets, readAt, SectionReader, type Packet } from './tsFile.js';

const PID_TOT = 0x0014;
const TABLE_TOT = 0x73;
const TOT_TIME_OFFSET = 3;
const DATE_TIME_SIZE = 5;
const DATE_SIZE = 2;
const UNDEFINED_BYTE = 0xff;
const NIBBLE_BITS = 4;
const NIBBLE_MASK = 0x0f;
const DECIMAL = 10;

const MILLISECONDS = 1000;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const DAY = 24 * SECONDS_PER_HOUR * MILLISECONDS;
const JST_OFFSET = 9 * SECONDS_PER_HOUR * MILLISECONDS;
/** 修正ユリウス日の起点 */
const MJD_EPOCH = Date.UTC(1858, 10, 17) - JST_OFFSET;

const PCR_FLAG = 0x10;
const PCR_FIELD_SIZE = 7;
const PCR_LAST_BYTE_OFFSET = 5;
const PCR_LAST_BIT_SHIFT = 7;
/** 上位32ビットに対する最下位1ビット分の倍率 */
const PCR_HIGH_SCALE = 2;
const PCR_PER_MILLISECOND = 90;
const PCR_WRAP = 2 ** 33;
const DURATION_READ_SIZE = 1_500_000;
/** 時刻が見つかるまで広げる読み取り範囲 */
const CLOCK_READ_SIZES = [4_000_000, 32_000_000];

export interface TimeSpan {
  readonly startAt: number;
  readonly endAt: number;
}

const readBcd = (value: number): number => (value >> NIBBLE_BITS) * DECIMAL + (value & NIBBLE_MASK);

/** BCD3バイトの時分秒(単位はミリ秒で未定義の場合はnull) */
export function readTime(data: Buffer): number | null {
  const [hours = UNDEFINED_BYTE, minutes = UNDEFINED_BYTE, seconds = UNDEFINED_BYTE] = data;
  if ([hours, minutes, seconds].every((value) => value === UNDEFINED_BYTE)) {
    return null;
  }
  const total = readBcd(hours) * SECONDS_PER_HOUR + readBcd(minutes) * SECONDS_PER_MINUTE + readBcd(seconds);
  return total * MILLISECONDS;
}

/** 日本時間の日時5バイト(未定義の場合はnull) */
export function readDateTime(data: Buffer): number | null {
  const time = readTime(data.subarray(DATE_SIZE, DATE_TIME_SIZE));
  if (time === null) {
    return null;
  }
  return MJD_EPOCH + data.readUInt16BE(0) * DAY + time;
}

function readPcr({ adaptation }: Packet): number | null {
  if (adaptation.length < PCR_FIELD_SIZE || (adaptation.readUInt8(0) & PCR_FLAG) === 0) {
    return null;
  }
  return adaptation.readUInt32BE(1) * PCR_HIGH_SCALE + (adaptation.readUInt8(PCR_LAST_BYTE_OFFSET) >> PCR_LAST_BIT_SHIFT);
}

/** 2つのPCRの間隔(ミリ秒) */
function elapsed(from: number, to: number): number {
  return Math.floor(((to - from + PCR_WRAP) % PCR_WRAP) / PCR_PER_MILLISECOND);
}

interface Clock {
  readonly pid: number;
  readonly first: number;
  readonly last: number;
  /** 最初のPCRに対応する日時 */
  readonly firstAt: number | null;
}

/** 範囲内の最初と最後のPCR(日時はTOTとの対応による計算) */
function readClock(data: Buffer): Clock | null {
  const reader = new SectionReader();
  let clock: Clock | null = null;
  for (const packet of iteratePackets(data)) {
    const pcr = readPcr(packet);
    if (clock === null) {
      if (pcr !== null) {
        clock = { pid: packet.pid, first: pcr, last: pcr, firstAt: null };
      }
      continue;
    }
    if (pcr !== null && packet.pid === clock.pid) {
      clock = { ...clock, last: pcr };
    }
    if (packet.pid === PID_TOT && clock.firstAt === null) {
      const section = reader.feed(packet).find((candidate) => candidate[0] === TABLE_TOT);
      const time = section && readDateTime(section.subarray(TOT_TIME_OFFSET));
      if (time) {
        clock = { ...clock, firstAt: time - elapsed(clock.first, clock.last) };
      }
    }
  }
  return clock;
}

/** 先頭と末尾のPCRからの長さ(単位はミリ秒で不明の場合はnull) */
export async function measureDuration(file: string): Promise<number | null> {
  const { size } = await stat(file);
  await using handle = await open(file);
  const head = readClock(await readAt(handle, 0, DURATION_READ_SIZE));
  const tail = readClock(await readAt(handle, Math.max(size - DURATION_READ_SIZE, 0), DURATION_READ_SIZE));
  if (head === null || tail === null || head.pid !== tail.pid) {
    return null;
  }
  return elapsed(head.first, tail.last);
}

/** TS内の時刻に基づく実際の録画期間(不明の場合はnull) */
export async function measureSpan(file: string): Promise<TimeSpan | null> {
  const { size } = await stat(file);
  await using handle = await open(file);
  const findClock = async (isTail: boolean): Promise<Clock | null> => {
    for (const length of CLOCK_READ_SIZES) {
      let position = 0;
      if (isTail) {
        position = Math.max(size - length, 0);
      }
      const clock = readClock(await readAt(handle, position, length));
      if (clock !== null && clock.firstAt !== null) {
        return clock;
      }
    }
    return null;
  };
  const head = await findClock(false);
  const tail = await findClock(true);
  if (head?.firstAt == null || tail?.firstAt == null) {
    return null;
  }
  return { startAt: head.firstAt, endAt: tail.firstAt + elapsed(tail.first, tail.last) };
}
