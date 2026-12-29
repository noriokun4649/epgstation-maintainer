import { ARIB_SYMBOLS } from './aribSymbols.js';

type Charset = 'kanji' | 'alnum' | 'hiragana' | 'katakana' | 'jisKatakana' | 'unsupported' | 'unsupportedWide';

const FINAL_BYTES = new Map<number, Charset>([
  [0x42, 'kanji'], [0x39, 'kanji'], [0x3b, 'kanji'], [0x3a, 'unsupportedWide'],
  [0x4a, 'alnum'], [0x36, 'alnum'],
  [0x30, 'hiragana'], [0x37, 'hiragana'],
  [0x31, 'katakana'], [0x38, 'katakana'],
  [0x49, 'jisKatakana'],
]);

const ESC = 0x1b;
const SPACE = 0x20;
const GR_SPACE = 0xa0;
const NEW_LINE = 0x0d;
const LOCK_SHIFT_0 = 0x0f;
const LOCK_SHIFT_1 = 0x0e;
const SINGLE_SHIFT_2 = 0x19;
const SINGLE_SHIFT_3 = 0x1d;
const MIDDLE_SIZE = 0x89;
const NORMAL_SIZE = 0x8a;
const COLOR = 0x90;
const CSI = 0x9b;
const CSI_FINAL_MIN = 0x40;
const CSI_FINAL_MAX = 0x7e;
const MULTI_BYTE = 0x24;
const DRCS = 0x20;
/** 文字集合の割り当て先の番号 */
const G0 = 0;
const G1 = 1;
const G2 = 2;
const G3 = 3;
const DESIGNATORS = new Map([[0x28, G0], [0x29, G1], [0x2a, G2], [0x2b, G3]]);
const LEFT_LOCK_SHIFTS = new Map([[0x6e, G2], [0x6f, G3]]);
const RIGHT_LOCK_SHIFTS = new Map([[0x7e, G1], [0x7d, G2], [0x7c, G3]]);
/** 制御符号に続く引数のバイト数 */
const CONTROL_PARAMETERS = new Map([
  [0x16, 1], [0x1c, 2], [0x91, 1], [0x93, 1], [0x94, 1], [0x97, 1], [0x98, 1], [0x9d, 2],
]);

const LOW_BITS = 0x7f;
const HIGH_BIT = 0x80;
const GRAPHIC_MIN = 0x21;
const GRAPHIC_MAX = 0x7e;
const HIRAGANA_ROW = 0x24;
const KATAKANA_ROW = 0x25;
const KANA_COMMON = new Map([[0x79, 'ー'], [0x7a, '。'], [0x7b, '「'], [0x7c, '」'], [0x7d, '、'], [0x7e, '・']]);
const HIRAGANA_REPEAT = new Map([[0x77, 'ゝ'], [0x78, 'ゞ']]);
const KATAKANA_REPEAT = new Map([[0x77, 'ヽ'], [0x78, 'ヾ']]);
const HALF_KATAKANA_FIRST = 0xff61;
const FULL_WIDTH_OFFSET = 0xfee0;
const FULL_WIDTH_SPACE = '\u3000';
const REPLACEMENT = '〓';

const eucDecoder = new TextDecoder('euc-jp', { fatal: true });

function decodeKanji(row: number, cell: number): string {
  const symbols = ARIB_SYMBOLS.get(row);
  if (symbols !== undefined) {
    return symbols[cell - GRAPHIC_MIN] || REPLACEMENT;
  }
  try {
    return eucDecoder.decode(Uint8Array.of(row | HIGH_BIT, cell | HIGH_BIT));
  } catch {
    return REPLACEMENT;
  }
}

function decodeKana(row: number, code: number, repeat: ReadonlyMap<number, string>): string {
  return KANA_COMMON.get(code) ?? repeat.get(code) ?? decodeKanji(row, code);
}

class Decoder {
  private position = 0;
  private readonly sets: Charset[] = ['kanji', 'alnum', 'hiragana', 'katakana'];
  private left = G0;
  private right = G2;
  private single: number | null = null;
  private isMiddle = false;
  private output = '';
  private readonly data: Uint8Array;

  constructor(data: Uint8Array) {
    this.data = data;
  }

  decode(): string {
    while (this.position < this.data.length) {
      const code = this.next();
      const low = code & LOW_BITS;
      if (code === SPACE || code === GR_SPACE) {
        this.appendSpace();
      } else if (low >= GRAPHIC_MIN && low <= GRAPHIC_MAX) {
        this.graphic(code);
      } else {
        this.control(code);
      }
    }
    return this.output;
  }

  /** 次の1バイト(終端では0) */
  private next(): number {
    const value = this.data[this.position] ?? 0;
    this.position += 1;
    return value;
  }

  private appendSpace(): void {
    if (this.isMiddle) {
      this.output += ' ';
    } else {
      this.output += FULL_WIDTH_SPACE;
    }
  }

  private takeCharset(code: number): Charset {
    let index = this.left;
    if ((code & HIGH_BIT) !== 0) {
      index = this.right;
    }
    if (this.single !== null) {
      index = this.single;
      this.single = null;
    }
    return this.sets[index] ?? 'unsupported';
  }

  private graphic(code: number): void {
    const low = code & LOW_BITS;
    switch (this.takeCharset(code)) {
      case 'kanji': {
        const cell = this.next() & LOW_BITS;
        if (cell >= GRAPHIC_MIN && cell <= GRAPHIC_MAX) {
          this.output += decodeKanji(low, cell);
        }
        break;
      }
      case 'unsupportedWide':
        this.next();
        this.output += REPLACEMENT;
        break;
      case 'alnum':
        this.appendAlnum(low);
        break;
      case 'hiragana':
        this.output += decodeKana(HIRAGANA_ROW, low, HIRAGANA_REPEAT);
        break;
      case 'katakana':
        this.output += decodeKana(KATAKANA_ROW, low, KATAKANA_REPEAT);
        break;
      case 'jisKatakana':
        this.output += String.fromCharCode(HALF_KATAKANA_FIRST + low - GRAPHIC_MIN);
        break;
      case 'unsupported':
        this.output += REPLACEMENT;
        break;
    }
  }

  private appendAlnum(code: number): void {
    if (this.isMiddle) {
      this.output += String.fromCharCode(code);
    } else {
      this.output += String.fromCharCode(code + FULL_WIDTH_OFFSET);
    }
  }

  private control(code: number): void {
    switch (code) {
      case NEW_LINE:
        this.output += '\n';
        break;
      case LOCK_SHIFT_0:
        this.left = G0;
        break;
      case LOCK_SHIFT_1:
        this.left = G1;
        break;
      case SINGLE_SHIFT_2:
        this.single = G2;
        break;
      case SINGLE_SHIFT_3:
        this.single = G3;
        break;
      case MIDDLE_SIZE:
        this.isMiddle = true;
        break;
      case NORMAL_SIZE:
        this.isMiddle = false;
        break;
      case ESC:
        this.escape();
        break;
      case COLOR:
        if (this.next() === SPACE) {
          this.next();
        }
        break;
      case CSI:
        this.skipCsi();
        break;
      default:
        this.position += CONTROL_PARAMETERS.get(code) ?? 0;
    }
  }

  private skipCsi(): void {
    while (this.position < this.data.length) {
      const code = this.next();
      if (code >= CSI_FINAL_MIN && code <= CSI_FINAL_MAX) {
        return;
      }
    }
  }

  private escape(): void {
    const code = this.next();
    this.left = LEFT_LOCK_SHIFTS.get(code) ?? this.left;
    this.right = RIGHT_LOCK_SHIFTS.get(code) ?? this.right;
    const single = DESIGNATORS.get(code);
    if (single !== undefined) {
      this.designate(single, this.next(), 'unsupported');
    } else if (code === MULTI_BYTE) {
      const next = this.next();
      const index = DESIGNATORS.get(next);
      if (index === undefined) {
        this.designate(G0, next, 'unsupportedWide');
      } else {
        this.designate(index, this.next(), 'unsupportedWide');
      }
    }
  }

  private designate(index: number, final: number, unsupported: Charset): void {
    if (final === DRCS) {
      this.next();
      this.sets[index] = unsupported;
    } else {
      this.sets[index] = FINAL_BYTES.get(final) ?? unsupported;
    }
  }
}

/** ARIB STD-B24 8単位符号からUnicodeへの変換 */
export function decodeArib(data: Uint8Array): string {
  return new Decoder(data).decode();
}
