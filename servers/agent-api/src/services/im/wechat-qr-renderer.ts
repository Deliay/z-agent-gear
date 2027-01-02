import QRCode from 'qrcode';

const DATA_IMAGE_RE = /^data:image\/[a-zA-Z0-9.+-]+;base64,/;

/**
 * 将上游二维码内容转换为可直接用于 `<img src>` 的图片 data URL（纯本地编码，不发起任何网络请求）：
 * - 空/纯空白返回 null；
 * - 已是 `data:image/*;base64,` 形态直接透传；
 * - 其余字符串使用 qrcode 本地编码为 PNG data URL；编码异常返回 null（不泄漏细节）。
 */
export async function renderWechatQrImageDataUrl(
  qrContent: string | null | undefined,
): Promise<string | null> {
  if (typeof qrContent !== 'string') return null;
  const content = qrContent.trim();
  if (!content) return null;
  if (DATA_IMAGE_RE.test(content)) return content;
  try {
    return await QRCode.toDataURL(content, {
      type: 'image/png',
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 320,
    });
  } catch {
    return null;
  }
}
