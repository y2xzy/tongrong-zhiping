import type {
  ChildArchiveRecord,
  LessonOutput,
  ObservationOutput,
  StructuredSupportBlocks,
  Toy3DOutput
} from '@shared/types';
import { ageGroupLabel, observationSceneLabel } from '@shared/agent/rules';

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br/>');
}

function downloadWordDoc(filename: string, title: string, bodyHtml: string): void {
  const html = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: "Microsoft YaHei", "SimSun", sans-serif; color: #1C2B25; line-height: 1.7; font-size: 11pt; }
  h1 { font-size: 16pt; color: #2B6E57; border-bottom: 2px solid #2B6E57; padding-bottom: 6px; }
  h2 { font-size: 13pt; color: #1C2B25; margin-top: 16px; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0; }
  th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; vertical-align: top; }
  th { background-color: #E5F2EC; }
  .box { border: 1px solid #d5ddd8; background: #FBF8F2; padding: 10px 12px; margin: 10px 0; }
  .note { color: #53635C; font-size: 9.5pt; }
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
  downloadTextFile(filename, '\ufeff' + html, 'application/msword;charset=utf-8');
}

export function exportLessonToWord(lesson: LessonOutput): void {
  const ageLabel = ageGroupLabel(lesson.ageGroup).replace('–', '-');
  const sectionsHtml = lesson.optimizedSections
    .map(
      (sec) => `
    <h2>${escapeHtml(sec.title)}</h2>
    <table>
      <tr><th style="width:45%">原教案片段</th><th>融合优化后（进班可直接执行）</th></tr>
      <tr><td>${escapeHtml(sec.original)}</td><td>${escapeHtml(sec.optimized)}</td></tr>
    </table>
    <p><strong>乡村随手可找材料：</strong>${escapeHtml(sec.ruralMaterials)}</p>
    <p><strong>孩子情绪起伏/卡住怎么办：</strong>${escapeHtml(sec.emergencyTip)}</p>
  `
    )
    .join('');

  const body = `
    <h1>${escapeHtml(lesson.lessonTitle)}（融合备课优化稿）</h1>
    <p class="note">适用班级：${ageLabel} ｜ 导出自「童融智评」乡村普惠幼儿园融合教育工作台</p>
    <div class="box">
      <strong>一、原教案值得保留的亮点：</strong><br/>
      ${lesson.strengths.map((s) => `• ${escapeHtml(s)}`).join('<br/>')}
    </div>
    <div class="box">
      <strong>二、需要留意的掉队卡点：</strong><br/>
      ${lesson.weaknesses.map((w) => `• 【${escapeHtml(w.section)}】${escapeHtml(w.risk)}`).join('<br/>')}
    </div>
    ${sectionsHtml}
    ${
      lesson.prepChecklist && lesson.prepChecklist.length > 0
        ? `<div class="box"><strong>三、进班前乡村材料准备单：</strong><br/>${lesson.prepChecklist
            .map((c) => `□ ${escapeHtml(c.text)}`)
            .join('<br/>')}</div>`
        : ''
    }
    <p class="note">${escapeHtml(lesson.disclaimer)}</p>
  `;
  downloadWordDoc(`${lesson.lessonTitle}-融合优化教案.doc`, lesson.lessonTitle, body);
}

export function exportObservationToWord(obs: ObservationOutput): void {
  const ageLabel = ageGroupLabel(obs.ageGroup).replace('–', '-');
  const body = `
    <h1>游戏观察与因材施教支持单 · ${escapeHtml(obs.childAlias)}</h1>
    <p class="note">年龄段：${ageLabel} ｜ 观察区角：${escapeHtml(observationSceneLabel(obs))} ｜ 支持级别：${escapeHtml(obs.tierLabel)}</p>
    <div class="box">
      <strong>一、发展状态与当前阶段（${escapeHtml(obs.partenStage.stageName)}）</strong><br/>
      ${escapeHtml(obs.stateAndStageSummary)}<br/><br/>
      <strong>孩子身上的闪光点：</strong><br/>
      ${obs.childStrengths.map((s) => `• ${escapeHtml(s)}`).join('<br/>')}
    </div>
    <h2>二、明天进班照着做（一日五场景）</h2>
    <table>
      <tr><th style="width:24%">一日生活场景</th><th>教师具体做法</th></tr>
      <tr><td>1. 入园与活动过渡</td><td>${escapeHtml(obs.iepPlan.arrivalTransition)}</td></tr>
      <tr><td>2. 集体教学调整</td><td>${escapeHtml(obs.iepPlan.groupActivity)}</td></tr>
      <tr><td>3. 区域游戏支持</td><td>${escapeHtml(obs.iepPlan.zonePlay)}</td></tr>
      <tr><td>4. 同伴互助引导</td><td>${escapeHtml(obs.iepPlan.peerSupport)}</td></tr>
      <tr><td>5. 生活照料与安静角</td><td>${escapeHtml(obs.iepPlan.dailyCare)}</td></tr>
    </table>
    <div class="box">
      <strong>三、发给家长 / 祖辈的温和沟通话术：</strong><br/>
      <strong>1. 发给爸爸妈妈（微信）：</strong><br/>${escapeHtml(obs.parentScript)}
      ${
        obs.grandparentScript
          ? `<br/><br/><strong>2. 跟爷爷奶奶 / 阿公阿婆口头聊：</strong><br/>${escapeHtml(obs.grandparentScript)}`
          : ''
      }
    </div>
    ${
      obs.checklistSteps && obs.checklistSteps.length > 0
        ? `<div class="box"><strong>四、明天进班 3 步行动清单：</strong><br/>${obs.checklistSteps
            .map((c) => `□ ${escapeHtml(c.text)}`)
            .join('<br/>')}</div>`
        : ''
    }
    <p class="note"><strong>转介与边界提醒：</strong>${escapeHtml(obs.referralNotice)}</p>
    <p class="note">${escapeHtml(obs.disclaimer)}</p>
  `;
  downloadWordDoc(`${obs.childAlias}-因材施教支持单.doc`, `${obs.childAlias}因材施教支持单`, body);
}

export function exportArchiveToWord(alias: string, records: ChildArchiveRecord[]): void {
  const rows = records
    .map(
      (r) => `
      <tr>
        <td>${escapeHtml(r.dateLabel)}</td>
        <td>${escapeHtml(r.playZone)}</td>
        <td>${escapeHtml(r.partenStageName)}</td>
        <td>语言 ${r.radarScores.language} / 社交 ${r.radarScores.social} / 情绪 ${r.radarScores.emotion} / 认知 ${r.radarScores.cognition} / 感统 ${r.radarScores.sensory}</td>
        <td>${escapeHtml(r.summary)}</td>
      </tr>
    `
    )
    .join('');

  const body = `
    <h1>${escapeHtml(alias)} · 学前融合阶段成长追踪档案</h1>
    <p class="note">注：档案使用幼儿化名，严守非医学诊断教育观察规范。</p>
    <table>
      <tr><th>观察日期</th><th>游戏区角</th><th>游戏阶段</th><th>五维观察评分（满分5）</th><th>阶段摘要</th></tr>
      ${rows}
    </table>
  `;
  downloadWordDoc(`${alias}-成长追踪档案.doc`, `${alias}成长档案`, body);
}

export function exportToyPrintGuideToWord(toy: Toy3DOutput): void {
  const { mesh, safety, costEstimate, sliceSettings } = toy.cadResult as {
    mesh: Toy3DOutput['cadResult']['mesh'];
    safety: Toy3DOutput['cadResult']['safety'];
    costEstimate: Toy3DOutput['cadResult']['costEstimate'];
    sliceSettings?: Toy3DOutput['cadResult']['costEstimate']['sliceSettings'];
  };
  const slice = sliceSettings ?? costEstimate.sliceSettings;

  const body = `
    <h1>3D 玩教具打印委托单与课堂玩法卡 · ${escapeHtml(toy.toyName)}</h1>
    <p class="note">适用需求：${escapeHtml(toy.sourceContext)}</p>
    <div class="box">
      <strong>打印店 / 学校机房直看参数（请配合已下载的 .STL 文件一起发送）：</strong><br/>
      • 成品外部尺寸：${mesh.bounds.widthMm} × ${mesh.bounds.depthMm} × ${mesh.bounds.heightMm} 毫米<br/>
      • 推荐材料：${escapeHtml(costEstimate.material)}（安全无异味，切勿使用含刺激性气味的 ABS）<br/>
      • 预计用料与时间：约 ${costEstimate.weightGrams} 克 PLA（材料成本约 ¥${costEstimate.materialCostYuan}），常规打印约 ${costEstimate.printTimeHours} 小时<br/>
      • 建议切片参数：层高 ${slice.layerHeightMm}mm ｜ 填充率 ${slice.infillPercent}% ｜ 支撑：${escapeHtml(slice.supports)}<br/>
      • 儿童防误吞检测：${escapeHtml(safety.badgeText)}（打印后请用砂纸轻磨毛刺）
    </div>
    <h2>拿回班里怎么带全班玩（三步法）</h2>
    ${toy.inclusivePlaySteps.map((s) => `<p>${escapeHtml(s)}</p>`).join('')}
    <div class="box">
      <strong>暂时没条件打印时，怎么用村里身边材料先顶上？</strong><br/>
      ${escapeHtml(toy.ruralAdaptationTips)}
    </div>
  `;
  downloadWordDoc(`${toy.toyName}-3D打印委托与玩法单.doc`, `${toy.toyName}打印与玩法单`, body);
}

export function exportQuickSummaryToWord(
  title: string,
  blocks?: StructuredSupportBlocks,
  plainReply?: string
): void {
  const labels = blocks?.labels ?? ['孩子表现', '可能需要的支持', '班级可以先做的一件事', '家园沟通建议'];
  const body = blocks
    ? `
      <h1>${escapeHtml(title)} · 观察与班级支持小结</h1>
      <p class="note">导出自「童融智评」乡村普惠幼儿园融合教育伙伴</p>
      <div class="box"><strong>${escapeHtml(labels[0])}：</strong><br/>${escapeHtml(blocks.behavior)}</div>
      <div class="box"><strong>${escapeHtml(labels[1])}：</strong><br/>${escapeHtml(blocks.support)}</div>
      <div class="box"><strong>${escapeHtml(labels[2])}：</strong><br/>${escapeHtml(blocks.firstAction)}</div>
      <div class="box"><strong>${escapeHtml(labels[3])}：</strong><br/>${escapeHtml(blocks.parentTip)}</div>
    `
    : `
      <h1>${escapeHtml(title)} · 融合支持小结</h1>
      <div class="box">${escapeHtml(plainReply || '')}</div>
    `;
  downloadWordDoc(`${title}-支持小结.doc`, `${title}支持小结`, body);
}
