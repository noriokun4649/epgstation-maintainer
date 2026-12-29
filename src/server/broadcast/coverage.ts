import type { TimeSpan } from './clock.js';

/** 欠けとみなさない不足時間 */
const MIN_TOLERANCE = 30_000;
const TOLERANCE_RATIO = 0.03;
/** 同じチャンネルの標準的なビットレートに対する下限 */
const MIN_RATE_RATIO = 0.5;
const MIN_RATE_SAMPLES = 5;
const MEDIAN_POSITION = 0.5;

export interface Coverage {
  /** 番組のうち録画済みの割合(不明の場合はnull) */
  readonly coverage: number | null;
  readonly missingHead: number | null;
  readonly missingTail: number | null;
  readonly isShort: boolean;
}

interface RateSample {
  readonly channelId: number;
  readonly size: number;
  readonly duration: number;
}

export const lengthOf = (span: TimeSpan): number => span.endAt - span.startAt;

export function isShortage(missing: number, program: TimeSpan): boolean {
  return missing > Math.max(MIN_TOLERANCE, lengthOf(program) * TOLERANCE_RATIO);
}

/** 標準的なビットレートに対する容量不足の有無 */
export function isSmallSize(size: number, duration: number, rate: number | undefined): boolean {
  return rate !== undefined && size < rate * duration * MIN_RATE_RATIO;
}

/** チャンネルごとの1ミリ秒あたりのバイト数の中央値 */
export function findRates(samples: readonly RateSample[]): Map<number, number> {
  const rates = new Map<number, number>();
  for (const [channelId, group] of Map.groupBy(samples, (sample) => sample.channelId)) {
    const values = group.map(({ size, duration }) => size / duration).sort((left, right) => left - right);
    const median = values[Math.floor(values.length * MEDIAN_POSITION)];
    if (values.length >= MIN_RATE_SAMPLES && median !== undefined) {
      rates.set(channelId, median);
    }
  }
  return rates;
}

/** 番組の時間に対する録画済みの割合と不足時間 */
export function measureCoverage(program: TimeSpan, span: TimeSpan | null, duration: number | null): Coverage {
  const length = lengthOf(program);
  if (span !== null && lengthOf(span) >= 0) {
    const missingHead = Math.min(Math.max(span.startAt - program.startAt, 0), length);
    const missingTail = Math.min(Math.max(program.endAt - span.endAt, 0), length);
    const missing = Math.min(missingHead + missingTail, length);
    return { coverage: 1 - missing / length, missingHead, missingTail, isShort: isShortage(missing, program) };
  }
  if (duration === null) {
    return { coverage: null, missingHead: null, missingTail: null, isShort: true };
  }
  return {
    coverage: Math.min(duration / length, 1),
    missingHead: null,
    missingTail: null,
    isShort: isShortage(length - duration, program),
  };
}
