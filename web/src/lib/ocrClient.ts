import { fnv1aHash, type ImagePurpose } from './imageCompress';

export type { ImagePurpose } from './imageCompress';

export interface OcrResult {
  ok: boolean;
  text: string;
  source: 'cloud-vision' | 'local-tesseract' | 'manual';
  route: 'ocr' | 'vision_behavior' | 'manual_required';
  purpose: ImagePurpose;
  allowLocalOcr: boolean;
  cached: boolean;
  code?: string;
  message: string;
}

export interface RecognizePhotoOptions {
  purpose?: ImagePurpose;
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (label: string, percent: number) => void;
  skipCache?: boolean;
}

const OCR_CACHE_LIMIT = 20;
const ocrCache = new Map<string, OcrResult>();

export function clearOcrCache(): void {
  ocrCache.clear();
}

function cacheKey(imageDataUrl: string, sceneHint: 'lesson' | 'observation', purpose: ImagePurpose): string {
  return `${sceneHint}|${purpose}|${fnv1aHash(imageDataUrl)}`;
}

function writeCache(key: string, result: OcrResult): void {
  if (!result.ok) return;
  ocrCache.set(key, result);
  if (ocrCache.size > OCR_CACHE_LIMIT) {
    const oldest = ocrCache.keys().next().value;
    if (oldest) ocrCache.delete(oldest);
  }
}

function makeResult(partial: Partial<OcrResult> & Pick<OcrResult, 'ok' | 'text' | 'source' | 'route' | 'purpose' | 'allowLocalOcr' | 'message'>): OcrResult {
  return { cached: false, ...partial };
}

/**
 * 统一图片处理入口：
 * - activity：只走视觉行为描述；无视觉接口或超时/失败时提示用文字/语音，绝不调用 Tesseract 回填乱码。
 * - document：走云端 OCR；云端不可用/失败时可回退浏览器 Tesseract。
 * - auto：交给服务端视觉分类；无视觉接口时明确要求教师手动选用途，不私自 OCR。
 * 独立超时（默认 30s）、可取消、同图同用途结果内存缓存；失败一律不改动教师已输入文字。
 */
export async function recognizePhoto(
  imageDataUrl: string,
  sceneHint: 'lesson' | 'observation',
  options: RecognizePhotoOptions = {}
): Promise<OcrResult> {
  const purpose: ImagePurpose = options.purpose ?? 'auto';
  const timeoutMs = options.timeoutMs ?? 30000;
  const onProgress = options.onProgress;
  const key = cacheKey(imageDataUrl, sceneHint, purpose);

  if (!options.skipCache) {
    const hit = ocrCache.get(key);
    if (hit) {
      const label =
        hit.route === 'vision_behavior'
          ? '已用缓存的活动照片描述'
          : hit.route === 'ocr'
            ? '已用缓存的老照片文字'
            : '已用缓存的识图结果';
      onProgress?.(label, 100);
      return { ...hit, cached: true, message: `${hit.message}（使用缓存，不会重复请求）` };
    }
  }

  if (options.signal?.aborted) {
    return makeResult({
      ok: false,
      text: '',
      source: 'manual',
      route: purpose === 'activity' ? 'vision_behavior' : purpose === 'document' ? 'ocr' : 'manual_required',
      purpose,
      allowLocalOcr: purpose === 'document',
      code: 'CLIENT_DISCONNECT',
      message: '已取消本次图片处理，已输入的内容保持不变。'
    });
  }

  onProgress?.(
    purpose === 'activity'
      ? '正在请视觉模型描述活动照片中的可观察行为...'
      : purpose === 'document'
        ? '正在识别教案/观察记录照片中的文字...'
        : '正在自动判断照片用途...',
    12
  );

  const controller = new AbortController();
  let timedOut = false;
  let clientCancelled = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => {
    clientCancelled = true;
    controller.abort();
  };
  if (options.signal) {
    if (options.signal.aborted) onAbort();
    else options.signal.addEventListener('abort', onAbort, { once: true });
  }

  let cloudFailure: OcrResult | null = null;
  let allowDocumentLocalFallback = false;

  try {
    const resp = await fetch('/api/ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageDataUrl, sceneHint, purpose }),
      signal: controller.signal
    });
    const data = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      text?: string;
      code?: string;
      route?: string;
      allowLocalOcr?: boolean;
      needsPurposeConfirm?: boolean;
      message?: string;
    };
    if (data.ok && data.text?.trim()) {
      const route =
        data.route === 'vision_behavior' || purpose === 'activity'
          ? 'vision_behavior'
          : data.route === 'ocr' || purpose === 'document'
            ? 'ocr'
            : 'manual_required';
      const result = makeResult({
        ok: true,
        text: data.text.trim(),
        source: 'cloud-vision',
        route,
        purpose: route === 'vision_behavior' ? 'activity' : purpose === 'document' ? 'document' : data.route === 'ocr' ? 'document' : 'activity',
        allowLocalOcr: false,
        code: data.code,
        message:
          route === 'vision_behavior'
            ? '已生成活动照片的客观行为描述，请核对或补充后发送（不会把照片文字当观察记录）。'
            : '已完成照片文字识别，请核对后在下方修改再发送。'
      });
      writeCache(key, result);
      onProgress?.('图片处理完成', 100);
      return result;
    }

    const code = data.code || '';
    const route: OcrResult['route'] =
      data.route === 'vision_behavior' || data.route === 'ocr' || data.route === 'manual_required'
        ? data.route
        : purpose === 'activity'
          ? 'vision_behavior'
          : purpose === 'document'
            ? 'ocr'
            : 'manual_required';
    cloudFailure = makeResult({
      ok: false,
      text: '',
      source: 'manual',
      route,
      purpose: data.needsPurposeConfirm ? 'auto' : purpose,
      allowLocalOcr: data.allowLocalOcr === true,
      code: code || 'VISION_NOT_CONFIGURED',
      message:
        data.message ||
        (purpose === 'activity'
          ? '当前无法识别活动照片，请直接用文字或语音描述孩子当时的表现，已输入的内容不会被覆盖。'
          : '照片处理没有成功，请直接用文字或语音描述，已输入的内容不会被覆盖。')
    });

    if (purpose === 'document' && data.allowLocalOcr !== false && (code === 'VISION_NOT_CONFIGURED' || data.allowLocalOcr === true)) {
      allowDocumentLocalFallback = true;
    }
  } catch {
    if (clientCancelled || options.signal?.aborted) {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      return makeResult({
        ok: false,
        text: '',
        source: 'manual',
        route: purpose === 'activity' ? 'vision_behavior' : purpose === 'document' ? 'ocr' : 'manual_required',
        purpose,
        allowLocalOcr: false,
        code: 'CLIENT_DISCONNECT',
        message: '已取消本次图片处理，已输入的内容保持不变。'
      });
    }
    const code = timedOut ? 'MODEL_TIMEOUT' : 'NETWORK_ERROR';
    cloudFailure = makeResult({
      ok: false,
      text: '',
      source: 'manual',
      route: purpose === 'activity' ? 'vision_behavior' : purpose === 'document' ? 'ocr' : 'manual_required',
      purpose,
      allowLocalOcr: purpose === 'document',
      code,
      message: timedOut
        ? `识图请求超过 ${Math.round(timeoutMs / 1000)} 秒未返回（MODEL_TIMEOUT）。${
            purpose === 'activity'
              ? '请直接用文字或语音描述活动照片，已输入的内容不会被覆盖。'
              : '请稍后重试或直接用文字描述，已输入的内容不会被覆盖。'
          }`
        : purpose === 'activity'
          ? '连接识图服务失败（NETWORK_ERROR）。活动照片不会用文字识别硬凑，请直接用文字或语音描述孩子当时的表现。'
          : '连接识图服务失败（NETWORK_ERROR）。请稍后重试或直接用文字描述，已输入的内容不会被覆盖。'
    });
    if (purpose === 'document' && !timedOut) allowDocumentLocalFallback = true;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }

  // 仅“教案或观察记录照片”允许本地 OCR 兜底；活动照片/自动分类绝不调用 Tesseract。
  if (purpose !== 'document' || !allowDocumentLocalFallback || clientCancelled || options.signal?.aborted) {
    onProgress?.('未改动已输入文字', 100);
    return (
      cloudFailure ??
      makeResult({
        ok: false,
        text: '',
        source: 'manual',
        route: purpose === 'activity' ? 'vision_behavior' : 'manual_required',
        purpose,
        allowLocalOcr: false,
        message: '当前无法处理这张照片，请直接用文字或语音描述，已输入的内容不会被覆盖。'
      })
    );
  }

  // Browser-side Tesseract OCR (lazy loaded on first document photo fallback)
  let worker: { recognize: (image: string) => Promise<{ data?: { text?: string } }>; terminate: () => Promise<unknown> } | null = null;
  try {
    onProgress?.('正在加载本地中文识字引擎（首次需几秒）...', 25);
    const { createWorker } = await import('tesseract.js');
    if (options.signal?.aborted) {
      return makeResult({
        ok: false,
        text: '',
        source: 'manual',
        route: 'ocr',
        purpose,
        allowLocalOcr: true,
        code: 'CLIENT_DISCONNECT',
        message: '已取消本次图片处理，已输入的内容保持不变。'
      });
    }
    worker = await createWorker('chi_sim+eng', 1, {
      logger: (m: { status?: string; progress?: number }) => {
        if (typeof m.progress === 'number') {
          const pct = Math.min(96, Math.max(30, Math.round(30 + m.progress * 65)));
          onProgress?.('正在逐行辨认手写/印刷文字...', pct);
        }
      }
    });

    const ret = await worker.recognize(imageDataUrl);
    const rawText = (ret.data?.text || '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (rawText.length >= 4) {
      onProgress?.('识字完成', 100);
      const result = makeResult({
        ok: true,
        text: rawText,
        source: 'local-tesseract',
        route: 'ocr',
        purpose,
        allowLocalOcr: true,
        message: '已用本地识字提取照片文字，可能有错别字，请核对后再发送（不会自动覆盖您原来的文字）。'
      });
      writeCache(key, result);
      return result;
    }
  } catch {
    // Graceful manual side-by-side fallback
  } finally {
    if (worker) await worker.terminate().catch(() => undefined);
  }

  onProgress?.('未改动已输入文字', 100);
  return makeResult({
    ok: false,
    text: '',
    source: 'manual',
    route: 'ocr',
    purpose,
    allowLocalOcr: true,
    message: '照片已载入，但这次没有提取到可用文字。请对照照片在下方打字或语音口述，已输入的内容不会被覆盖。'
  });
}

/** 兼容旧调用：默认按教案/观察记录文档 OCR 处理；新代码请直接用 recognizePhoto 明确用途。 */
export async function recognizePhotoText(
  imageDataUrl: string,
  sceneHint: 'lesson' | 'observation',
  onProgress?: (label: string, percent: number) => void
): Promise<OcrResult> {
  return recognizePhoto(imageDataUrl, sceneHint, { purpose: 'document', onProgress });
}

/**
 * Generates a realistic warm wooden desk notebook photo for zero-prep classroom demo.
 */
export function createSampleNotebookPhoto(sceneHint: 'lesson' | 'observation'): {
  dataUrl: string;
  sampleText: string;
  filename: string;
} {
  const isLesson = sceneHint === 'lesson';
  const sampleText = isLesson
    ? '《小班科学活动：认识红色和黄色》\n活动目标：1. 认识红色和黄色并大声说出名字；2. 用塑料小纽扣按颜色分类。\n活动准备：红黄小塑料纽扣若干、色卡两张。\n活动过程：老师讲解色卡10分钟，要求安静坐好轮流大声回答；每组一盒小纽扣自己抓握分类；表扬声音最响的小朋友。'
    : '建构区观察记录（4岁小宇）：\n今天上午小宇一个人在角落里反复把小木块和车轮排成一长排，持续了15分钟，排得非常整齐。老师叫他名字两次他没有抬头看人。旁边小朋友拿走他手边积木时，他突然大哭并用双手推了对方一下，没有说“不要拿”。有家长之前问我他是不是有自闭症，我也好焦虑不知道怎么教。';

  if (typeof document === 'undefined') {
    return {
      dataUrl: '',
      sampleText,
      filename: isLesson ? '手写备课本拍照.png' : '游戏观察手记.png'
    };
  }

  const canvas = document.createElement('canvas');
  canvas.width = 680;
  canvas.height = 400;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      dataUrl: '',
      sampleText,
      filename: isLesson ? '手写备课本拍照.png' : '游戏观察手记.png'
    };
  }

  const deskGrad = ctx.createLinearGradient(0, 0, 680, 400);
  deskGrad.addColorStop(0, '#DFCEB7');
  deskGrad.addColorStop(1, '#CDB79B');
  ctx.fillStyle = deskGrad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = 'rgba(130, 96, 62, 0.08)';
  ctx.lineWidth = 2;
  for (let y = 12; y < canvas.height; y += 22) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(220, y + 4, 450, y - 4, 680, y + 2);
    ctx.stroke();
  }

  ctx.save();
  ctx.translate(340, 200);
  ctx.rotate(-0.015);
  ctx.shadowColor = 'rgba(24, 34, 32, 0.22)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 8;
  ctx.fillStyle = '#FFFDF8';
  ctx.fillRect(-295, -168, 590, 336);
  ctx.restore();

  ctx.save();
  ctx.translate(340, 200);
  ctx.rotate(-0.015);

  ctx.strokeStyle = 'rgba(30, 86, 65, 0.14)';
  ctx.lineWidth = 1;
  for (let y = -110; y < 145; y += 31) {
    ctx.beginPath();
    ctx.moveTo(-270, y);
    ctx.lineTo(270, y);
    ctx.stroke();
  }

  ctx.strokeStyle = '#C2572E';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-270, -124);
  ctx.lineTo(270, -124);
  ctx.stroke();

  ctx.fillStyle = '#182220';
  ctx.font = 'bold 17px "Source Han Serif SC", "Songti SC", Georgia, serif';
  ctx.fillText(
    isLesson ? '手写教案备课本 · 小班《认识红黄》' : '区角游戏观察手记 · 建构区（小宇）',
    -266,
    -135
  );

  const lines = sampleText.split('\n').flatMap((l) => l.match(/.{1,27}/g) ?? [l]);
  ctx.fillStyle = '#25426B';
  ctx.font = '16px "KaiTi", "STKaiti", "PingFang SC", sans-serif';
  lines.slice(0, 8).forEach((line, idx) => {
    ctx.fillText(line, -264, -88 + idx * 31);
  });
  ctx.restore();

  return {
    dataUrl: canvas.toDataURL('image/png'),
    sampleText,
    filename: isLesson ? '手写备课本拍照.png' : '游戏观察手记.png'
  };
}
