// Adapted from ModMind desktop 89b6fdc6f377e0fd188a94a9d1424e91e1c0950c vendor/mc-offline-tool/src/nbt.mjs.
// Mobile caps the decoded size, nesting and allocation before schematic validation.
import zlib from 'node:zlib';

export const TAG = {
  END: 0, BYTE: 1, SHORT: 2, INT: 3, LONG: 4, FLOAT: 5, DOUBLE: 6,
  BYTE_ARRAY: 7, STRING: 8, LIST: 9, COMPOUND: 10, INT_ARRAY: 11, LONG_ARRAY: 12,
};

class Reader {
  constructor(buf) { this.b = buf; this.p = 0; }
  ensure(n) { if(!Number.isInteger(n) || n < 0 || this.p+n > this.b.length) throw new Error('NBT 文件不完整或长度字段无效'); }
  u1() { this.ensure(1); return this.b[this.p++]; }
  i1() { const v = this.b.readInt8(this.p); this.p += 1; return v; }
  i2() { const v = this.b.readInt16BE(this.p); this.p += 2; return v; }
  i4() { const v = this.b.readInt32BE(this.p); this.p += 4; return v; }
  i8() {
    // 用 BigInt 读，再按需要降级：NBT 的 Long 常被用作位数组容器，不能丢精度
    const v = this.b.readBigInt64BE(this.p); this.p += 8; return v;
  }
  f4() { const v = this.b.readFloatBE(this.p); this.p += 4; return v; }
  f8() { const v = this.b.readDoubleBE(this.p); this.p += 8; return v; }
  str() { this.ensure(2); const n = this.b.readUInt16BE(this.p); this.p += 2;this.ensure(n); const s = this.b.toString('utf8', this.p, this.p + n); this.p += n; return s; }
  bytes(n) { this.ensure(n);const v = this.b.subarray(this.p, this.p + n); this.p += n; return v; }
}

function readPayload(r, type, depth = 0) {
  if(depth>32)throw new Error('NBT 嵌套超过 32 层');
  switch (type) {
    case TAG.BYTE: return r.i1();
    case TAG.SHORT: return r.i2();
    case TAG.INT: return r.i4();
    case TAG.LONG: return r.i8();
    case TAG.FLOAT: return r.f4();
    case TAG.DOUBLE: return r.f8();
    case TAG.BYTE_ARRAY: { const n = r.i4(); return r.bytes(n); }
    case TAG.STRING: return r.str();
    case TAG.LIST: {
      const itemType = r.u1();
      const n = r.i4();
      if(n < 0 || n > 65536 || n > r.b.length-r.p || itemType===TAG.END && n)throw new Error('NBT 列表长度无效或超过限制');
      const out = new Array(n);
      for (let i = 0; i < n; i++) out[i] = readPayload(r, itemType, depth+1);
      return out;
    }
    case TAG.COMPOUND: {
      const out = Object.create(null);
      for (;;) {
        const t = r.u1();
        if (t === TAG.END) break;
        const name = r.str();
        if (Object.hasOwn(out, name)) throw new Error('NBT 包含重复标签');
        out[name] = readPayload(r, t, depth+1);
      }
      return out;
    }
    case TAG.INT_ARRAY: { const n = r.i4();r.ensure(n*4); const out = new Int32Array(n); for (let i = 0; i < n; i++) out[i] = r.i4(); return out; }
    case TAG.LONG_ARRAY: { const n = r.i4();r.ensure(n*8); const out = new Array(n); for (let i = 0; i < n; i++) out[i] = r.i8(); return out; }
    default: throw new Error('未知的 NBT tag 类型: ' + type);
  }
}

/** 解析 NBT 字节流 -> { name, value } */
export function parseNbt(buf) {
  const r = new Reader(buf);
  const type = r.u1();
  if (type !== TAG.COMPOUND) throw new Error('NBT 根标签必须是 compound');
  const name = r.str();
  const value = readPayload(r, type);
  if (r.p !== buf.length) throw new Error('NBT 根标签后有多余数据');
  return { name, value };
}

/** 自动识别 gzip / zlib / 裸 NBT。建筑文件基本都是 gzip。 */
export function maybeDecompress(buf) {
  if (buf.length > 2*1024*1024)throw new Error('NBT 超过 2 MiB');
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) return zlib.gunzipSync(buf,{maxOutputLength:2*1024*1024});
  // zlib 头：0x78 开头
  if (buf.length >= 2 && buf[0] === 0x78) {
    return zlib.inflateSync(buf,{maxOutputLength:2*1024*1024});
  }
  return buf;
}

/** 一步到位：从文件字节读出 NBT 根 compound */
export function readNbtFile(buf) {
  return parseNbt(maybeDecompress(buf));
}

