export const TAG: Record<'END'|'BYTE'|'SHORT'|'INT'|'LONG'|'FLOAT'|'DOUBLE'|'BYTE_ARRAY'|'STRING'|'LIST'|'COMPOUND'|'INT_ARRAY'|'LONG_ARRAY', number>
export function readNbtFile(buffer: Buffer): { name: string; value: Record<string, unknown> }
