export interface OcrResult {
  ok: boolean;
  text: string;
  source: 'cloud-vision' | 'local-tesseract' | 'manual';
  message: string;
}

export async function recognizePhotoText(
  imageDataUrl: string,
  sceneHint: 'lesson' | 'observation',
  onProgress?: (label: string, percent: number) => void
): Promise<OcrResult> {
  onProgress?.('正在尝试识别照片文字...', 12);

  try {
    const resp = await fetch('/api/ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageDataUrl, sceneHint })
    });
    if (resp.ok) {
      const data = (await resp.json()) as { ok: boolean; text?: string; message?: string };
      if (data.ok && data.text?.trim()) {
        onProgress?.('识字完成', 100);
        return {
          ok: true,
          text: data.text.trim(),
          source: 'cloud-vision',
          message: '已完成云端识字提取，请核对后直接发送。'
        };
      }
    }
  } catch {
    // Fall back to local browser OCR
  }

  // Browser-side Tesseract OCR (lazy loaded on first photo upload)
  try {
    onProgress?.('正在加载本地中文识字引擎（首次需几秒）...', 25);
    const { createWorker } = await import('tesseract.js');
    const worker = await createWorker('chi_sim+eng', 1, {
      logger: (m: { status?: string; progress?: number }) => {
        if (typeof m.progress === 'number') {
          const pct = Math.min(96, Math.max(30, Math.round(30 + m.progress * 65)));
          onProgress?.('正在逐行辨认手写/印刷文字...', pct);
        }
      }
    });

    try {
      const ret = await worker.recognize(imageDataUrl);
      const rawText = (ret.data?.text || '')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

      if (rawText.length >= 4) {
        onProgress?.('识字完成', 100);
        return {
          ok: true,
          text: rawText,
          source: 'local-tesseract',
          message: '已自动提取照片文字（若有少数错别字可直接修改后发送）。'
        };
      }
    } finally {
      await worker.terminate();
    }
  } catch {
    // Graceful manual side-by-side fallback
  }

  return {
    ok: false,
    text: '',
    source: 'manual',
    message: '照片已载入！若当前网络无法加载字库，请对照缩略图在下方打字或用语音口述即可。'
  };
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
