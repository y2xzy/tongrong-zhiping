/** 图片用途：活动照片走视觉行为描述；教案/观察记录照片走 OCR；auto 由服务端视觉分类，无视觉时要求教师手动选。 */
export type ImagePurpose = 'activity' | 'document' | 'auto';

export const IMAGE_PURPOSE_LABELS: Record<ImagePurpose, string> = {
  auto: '自动判断',
  activity: '活动照片',
  document: '教案或记录照片'
};

export const DEFAULT_MAX_IMAGE_EDGE = 1280;
export const DEFAULT_JPEG_QUALITY = 0.8;

export function computeScaledSize(
  width: number,
  height: number,
  maxEdge = DEFAULT_MAX_IMAGE_EDGE
): { width: number; height: number } {
  const w = Math.max(0, Math.round(width));
  const h = Math.max(0, Math.round(height));
  if (w === 0 || h === 0) return { width: w, height: h };
  const longest = Math.max(w, h);
  if (!Number.isFinite(maxEdge) || maxEdge <= 0 || longest <= maxEdge) return { width: w, height: h };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale))
  };
}

/** 估算 data URL 的近似字节数（不依赖 atob，便于单测与浏览器共用）。 */
export function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return dataUrl.length;
  const payload = dataUrl.slice(comma + 1);
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}

export interface CompressedImage {
  dataUrl: string;
  originalBytes: number;
  compressedBytes: number;
  originalWidth: number;
  originalHeight: number;
  width: number;
  height: number;
  compressed: boolean;
}

/** 读取图片并压缩到最长边不超过 maxEdge、JPEG 质量 quality；失败时原样返回，不阻塞上传。 */
export async function compressImageDataUrl(
  dataUrl: string,
  maxEdge = DEFAULT_MAX_IMAGE_EDGE,
  quality = DEFAULT_JPEG_QUALITY
): Promise<CompressedImage> {
  const originalBytes = estimateDataUrlBytes(dataUrl);
  const fallback: CompressedImage = {
    dataUrl,
    originalBytes,
    compressedBytes: originalBytes,
    originalWidth: 0,
    originalHeight: 0,
    width: 0,
    height: 0,
    compressed: false
  };
  if (typeof document === 'undefined' || !dataUrl.startsWith('data:image/')) return fallback;

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const originalWidth = img.naturalWidth || img.width;
        const originalHeight = img.naturalHeight || img.height;
        const target = computeScaledSize(originalWidth, originalHeight, maxEdge);
        const needsResize = target.width !== originalWidth || target.height !== originalHeight;
        const canvas = document.createElement('canvas');
        canvas.width = target.width;
        canvas.height = target.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(fallback);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, target.width, target.height);
        const compressedDataUrl = canvas.toDataURL('image/jpeg', quality);
        const compressedBytes = estimateDataUrlBytes(compressedDataUrl);
        const useCompressed = needsResize || compressedBytes < originalBytes;
        resolve({
          dataUrl: useCompressed ? compressedDataUrl : dataUrl,
          originalBytes,
          compressedBytes: useCompressed ? compressedBytes : originalBytes,
          originalWidth,
          originalHeight,
          width: target.width,
          height: target.height,
          compressed: useCompressed
        });
      } catch {
        resolve(fallback);
      }
    };
    img.onerror = () => resolve(fallback);
    img.src = dataUrl;
  });
}

/** 读取 File/Blob 为 data URL。 */
export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

/** 简单 FNV-1a 哈希，用于图片/OCR 结果缓存键（不用于安全用途）。 */
export function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  const len = input.length;
  // 对大图只抽样首尾和中段，避免每次都对几 MB 字符串全量计算
  const samples: string[] = [];
  if (len <= 4096) {
    samples.push(input);
  } else {
    samples.push(input.slice(0, 1024), input.slice(Math.floor(len / 2) - 512, Math.floor(len / 2) + 512), input.slice(-1024));
  }
  const sample = samples.join('|');
  for (let i = 0; i < sample.length; i += 1) {
    hash ^= sample.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(36)}_${len.toString(36)}`;
}