import { open, stat, type FileHandle } from 'node:fs/promises';

export const PACKET_SIZE = 188;
const SYNC_BYTE = 0x47;
const SYNC_PROBE_PACKETS = 5;
const FLAG_OFFSET = 3;
const SCRAMBLE_MASK = 0xc0;
const INSPECT_PACKETS = 50_000;
const SAMPLE_PACKETS = 2000;
const SAMPLE_POSITIONS = [0.1, 0.5, 0.9];
const MIN_SYNC_RATIO = 0.9999;
/** 抜き取り検査でスクランブルとみなす割合 */
export const MIN_SCRAMBLED_SAMPLE_RATIO = 0.01;
const TS_NAME_PATTERN = /\.(ts|m2ts)$/i;

const HEADER_SIZE = 4;
const TRANSPORT_ERROR = 0x80;
const PAYLOAD_START = 0x40;
const PID_MASK = 0x1fff;
const PAYLOAD_FLAG = 0x10;
const ADAPTATION_FLAG = 0x20;
const COUNTER_MASK = 0x0f;
const SECTION_HEADER_SIZE = 3;
const SECTION_LENGTH_MASK = 0x0fff;
const STUFFING = 0xff;

const CRC_POLYNOMIAL = 0x04c11db7;
const CRC_INITIAL = 0xffffffff;
const CRC_TOP_BIT = 0x80000000;
const CRC_TABLE_SIZE = 256;
const CRC_TOP_SHIFT = 24;
const BITS_PER_BYTE = 8;

export const isTsName = (name: string): boolean => TS_NAME_PATTERN.test(name);

/** パケット集計 */
export class Inspection {
  total = 0;
  synced = 0;
  scrambled = 0;

  add(data: Buffer): void {
    for (let start = 0; start + PACKET_SIZE <= data.length; start += PACKET_SIZE) {
      this.total += 1;
      if (data[start] === SYNC_BYTE) {
        this.synced += 1;
      }
      if ((data.readUInt8(start + FLAG_OFFSET) & SCRAMBLE_MASK) !== 0) {
        this.scrambled += 1;
      }
    }
  }

  get scrambledRatio(): number {
    if (this.total === 0) {
      return 0;
    }
    return this.scrambled / this.total;
  }

  get isValid(): boolean {
    return this.total > 0 && this.synced / this.total >= MIN_SYNC_RATIO;
  }
}

/** 先頭パケットの位置 */
function findOffset(data: Buffer): number | null {
  if (data.length < PACKET_SIZE * (SYNC_PROBE_PACKETS + 1)) {
    return null;
  }
  for (let offset = 0; offset < PACKET_SIZE; offset += 1) {
    let count = 0;
    while (count < SYNC_PROBE_PACKETS && data[offset + count * PACKET_SIZE] === SYNC_BYTE) {
      count += 1;
    }
    if (count === SYNC_PROBE_PACKETS) {
      return offset;
    }
  }
  return null;
}

/** 指定位置から最大lengthバイトの読み取り */
export async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled);
    if (bytesRead === 0) {
      break;
    }
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}

/** ファイル全体の集計 */
export async function inspect(file: string, onProgress: (processed: number) => void): Promise<Inspection> {
  const result = new Inspection();
  await using handle = await open(file);
  const offset = findOffset(await readAt(handle, 0, PACKET_SIZE * (SYNC_PROBE_PACKETS + 1)));
  if (offset === null) {
    return result;
  }
  let position = offset;
  while (true) {
    const data = await readAt(handle, position, PACKET_SIZE * INSPECT_PACKETS);
    if (data.length < PACKET_SIZE) {
      return result;
    }
    result.add(data);
    position += data.length;
    onProgress(position);
  }
}

/** 数か所の抜き取り集計 */
export async function sample(file: string): Promise<Inspection> {
  const result = new Inspection();
  const { size } = await stat(file);
  await using handle = await open(file);
  for (const position of SAMPLE_POSITIONS) {
    const data = await readAt(handle, Math.floor(size * position), PACKET_SIZE * SAMPLE_PACKETS);
    const offset = findOffset(data);
    if (offset !== null) {
      result.add(data.subarray(offset));
    }
  }
  return result;
}

const CRC_TABLE = Uint32Array.from({ length: CRC_TABLE_SIZE }, (_, value) => {
  let crc = value << CRC_TOP_SHIFT;
  for (let bit = 0; bit < BITS_PER_BYTE; bit += 1) {
    const isCarry = (crc & CRC_TOP_BIT) !== 0;
    crc <<= 1;
    if (isCarry) {
      crc ^= CRC_POLYNOMIAL;
    }
  }
  return crc >>> 0;
});

/** MPEG-2 CRC(正しいセクションでは0) */
function crc32(data: Buffer): number {
  let crc = CRC_INITIAL;
  for (const byte of data) {
    crc = (crc << BITS_PER_BYTE) ^ (CRC_TABLE[(crc >>> CRC_TOP_SHIFT) ^ byte] ?? 0);
  }
  return crc >>> 0;
}

/** パケットの内容 */
export interface Packet {
  readonly pid: number;
  readonly data: Buffer;
  readonly adaptation: Buffer;
}

export function* iteratePackets(data: Buffer): Generator<Packet> {
  const offset = findOffset(data);
  if (offset === null) {
    return;
  }
  for (let start = offset; start + PACKET_SIZE <= data.length; start += PACKET_SIZE) {
    const header = data.readUInt16BE(start + 1);
    if (data[start] !== SYNC_BYTE || (data.readUInt8(start + 1) & TRANSPORT_ERROR) !== 0) {
      continue;
    }
    const packet = data.subarray(start, start + PACKET_SIZE);
    let adaptation = packet.subarray(0, 0);
    if ((packet.readUInt8(FLAG_OFFSET) & ADAPTATION_FLAG) !== 0) {
      adaptation = packet.subarray(HEADER_SIZE + 1, HEADER_SIZE + 1 + packet.readUInt8(HEADER_SIZE));
    }
    yield { pid: header & PID_MASK, data: packet, adaptation };
  }
}

/** 1つのPIDのセクション組み立て */
export class SectionReader {
  private buffer: Buffer | null = null;
  private counter: number | null = null;

  /** パケットの追加と完成したセクションの一覧 */
  feed(packet: Packet): Buffer[] {
    const flags = packet.data.readUInt8(FLAG_OFFSET);
    if ((flags & SCRAMBLE_MASK) !== 0 || (flags & PAYLOAD_FLAG) === 0) {
      return [];
    }
    let start = HEADER_SIZE;
    if ((flags & ADAPTATION_FLAG) !== 0) {
      start += 1 + packet.data.readUInt8(HEADER_SIZE);
    }
    const payload = packet.data.subarray(start);
    const counter = flags & COUNTER_MASK;
    if (payload.length === 0 || counter === this.counter) {
      return [];
    }
    if (this.counter === null || counter !== ((this.counter + 1) & COUNTER_MASK)) {
      this.buffer = null;
    }
    this.counter = counter;

    if ((packet.data.readUInt8(1) & PAYLOAD_START) === 0) {
      return this.append(payload);
    }
    const pointer = payload.readUInt8(0) + 1;
    const sections = this.append(payload.subarray(1, pointer));
    this.buffer = Buffer.alloc(0);
    return [...sections, ...this.append(payload.subarray(pointer))];
  }

  private append(payload: Buffer): Buffer[] {
    if (this.buffer === null) {
      return [];
    }
    let buffer = Buffer.concat([this.buffer, payload]);
    const sections: Buffer[] = [];
    while (buffer.length >= SECTION_HEADER_SIZE && buffer[0] !== STUFFING) {
      const length = (buffer.readUInt16BE(1) & SECTION_LENGTH_MASK) + SECTION_HEADER_SIZE;
      if (buffer.length < length) {
        break;
      }
      const section = buffer.subarray(0, length);
      if (crc32(section) === 0) {
        sections.push(section);
      }
      buffer = buffer.subarray(length);
    }
    this.buffer = buffer;
    if (buffer[0] === STUFFING) {
      this.buffer = null;
    }
    return sections;
  }
}
