/**
 * 交互式 PTY 终端 base64 编解码（Issue #725）。
 *
 * 契约 `pty:data` 为 base64 字节块（UTF-8/ANSI 任意字节、块边界可切断）：
 * - 输入：xterm `onData` 文本 → UTF-8 字节 → base64；
 * - 输出：base64 → 原始字节交给 xterm 自行重组 UTF-8 跨块序列。
 */

/** UTF-8 文本 → base64（分块避免超长参数导致栈溢出） */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

/** base64 → 字节块（保持任意字节保真，UTF-8 跨块切断交给 xterm 重组） */
export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** 终端输入文本 → base64 字节块 */
export function textToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}
