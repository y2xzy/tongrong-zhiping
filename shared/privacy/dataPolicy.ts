/**
 * 童融智评 P0-3 数据分级与保存期限（前后端共用）。
 * 只描述数据治理规则，不包含任何真实数据或密钥。
 */

export type SensitivityLevel = 'internal' | 'sensitive' | 'highly_sensitive';

export interface SensitivityLevelMeta {
  key: SensitivityLevel;
  label: string;
  rank: number;
  description: string;
}

export const SENSITIVITY_LEVELS: Record<SensitivityLevel, SensitivityLevelMeta> = {
  internal: {
    key: 'internal',
    label: '内部',
    rank: 1,
    description: '仅登录账号可见的运行/配置类信息，不含儿童及家庭敏感内容。'
  },
  sensitive: {
    key: 'sensitive',
    label: '敏感',
    rank: 2,
    description: '含教师账号、班级或会话标识，泄露会影响教师或园所隐私。'
  },
  highly_sensitive: {
    key: 'highly_sensitive',
    label: '高度敏感',
    rank: 3,
    description: '含儿童化名、观察记录、成长档案、图片或导出内容，仅限当前登录账号访问与授权处理。'
  }
};

export type SensitiveDataType =
  | 'session'
  | 'className'
  | 'childAlias'
  | 'observationRecord'
  | 'archive'
  | 'longTermMemory'
  | 'feedback'
  | 'image'
  | 'voice'
  | 'exportFile';

export type DeleteScope = 'session' | 'child' | 'class' | 'memory' | 'account';

export interface DataPolicyEntry {
  type: SensitiveDataType;
  label: string;
  level: SensitivityLevel;
  levelLabel: string;
  /** 典型敏感字段（用于导出前提示，不是完整枚举） */
  fields: string[];
  /** 服务端保存形态说明 */
  storage: string;
  /** 保存期限（天）；0 表示当前不落盘；null 表示随账号/记录主动删除，不做自动过期 */
  retentionDays: number | null;
  retentionNote: string;
  /** 是否由服务端自动清理过期数据 */
  autoPurge: boolean;
  deleteScopes: DeleteScope[];
}

export const EXPORT_RETENTION_DAYS = 7;

export const DATA_POLICY: Record<SensitiveDataType, DataPolicyEntry> = {
  session: {
    type: 'session',
    label: '会话',
    level: 'sensitive',
    levelLabel: SENSITIVITY_LEVELS.sensitive.label,
    fields: ['会话标题', '消息正文', '消息内的图片 dataUrl', '关联画布成果'],
    storage: '服务端工作区 workspace/<账号>.json 的 sessions 集合（按账号隔离）',
    retentionDays: 180,
    retentionNote: '建议保留不超过 180 天；教师可随时删除单条会话，删除后旧摘要/记忆/缓存导入不再恢复',
    autoPurge: false,
    deleteScopes: ['session', 'account']
  },
  className: {
    type: 'className',
    label: '班级',
    level: 'sensitive',
    levelLabel: SENSITIVITY_LEVELS.sensitive.label,
    fields: ['班级名称/班型', '班级记忆标签'],
    storage: '随会话、班级记忆保存在当前账号工作区',
    retentionDays: 180,
    retentionNote: '随所属会话/记忆保存；可用班级删除接口按班级标识清理，账号删除时一并清理',
    autoPurge: false,
    deleteScopes: ['class', 'account']
  },
  childAlias: {
    type: 'childAlias',
    label: '孩子化名',
    level: 'sensitive',
    levelLabel: SENSITIVITY_LEVELS.sensitive.label,
    fields: ['孩子化名', '同学记忆标签', '档案中的化名'],
    storage: '随会话、成长档案、同学记忆保存在当前账号工作区',
    retentionDays: 180,
    retentionNote: '只允许使用化名，不保存真实姓名；可用孩子删除接口清理，账号删除时一并清理',
    autoPurge: false,
    deleteScopes: ['child', 'account']
  },
  observationRecord: {
    type: 'observationRecord',
    label: '观察记录',
    level: 'highly_sensitive',
    levelLabel: SENSITIVITY_LEVELS.highly_sensitive.label,
    fields: ['观察原文', '行为描述', '五大能力分析', '家园沟通话术'],
    storage: '保存在会话消息/画布成果/成长档案/助手任务记录中的结构化结果',
    retentionDays: 180,
    retentionNote: '建议保留不超过 180 天；随会话、孩子、账号删除接口清理，不用于公共知识库',
    autoPurge: false,
    deleteScopes: ['session', 'child', 'account']
  },
  archive: {
    type: 'archive',
    label: '成长档案',
    level: 'highly_sensitive',
    levelLabel: SENSITIVITY_LEVELS.highly_sensitive.label,
    fields: ['孩子化名', '班型', '场景', '观察摘要', '记录正文'],
    storage: '服务端工作区 archives 集合（按账号隔离）',
    retentionDays: 365,
    retentionNote: '建议保留不超过 365 天；教师可随时按孩子/账号删除，删除后检索与导出不再返回',
    autoPurge: false,
    deleteScopes: ['child', 'account']
  },
  longTermMemory: {
    type: 'longTermMemory',
    label: '长期记忆',
    level: 'highly_sensitive',
    levelLabel: SENSITIVITY_LEVELS.highly_sensitive.label,
    fields: ['教师偏好', '班级记忆', '同学记忆摘要', '会话摘要'],
    storage: '服务端工作区 memories 集合；仅用于当前账号规划器注入',
    retentionDays: 180,
    retentionNote: '建议保留不超过 180 天；支持单条/全部删除，删除后立即停止召回且拒绝缓存导入复活',
    autoPurge: false,
    deleteScopes: ['memory', 'session', 'child', 'class', 'account']
  },
  feedback: {
    type: 'feedback',
    label: '反馈',
    level: 'sensitive',
    levelLabel: SENSITIVITY_LEVELS.sensitive.label,
    fields: ['脱敏后的反馈内容', '脱敏后的会话标题', '处理备注'],
    storage: '服务端工作区 feedbacks 集合；只保存脱敏文本，不保存原始聊天与手机号/密钥/Cookie',
    retentionDays: 365,
    retentionNote: '建议保留不超过 365 天；随会话/账号删除接口清理',
    autoPurge: false,
    deleteScopes: ['session', 'account']
  },
  image: {
    type: 'image',
    label: '图片',
    level: 'highly_sensitive',
    levelLabel: SENSITIVITY_LEVELS.highly_sensitive.label,
    fields: ['会话消息图片 dataUrl', '图片中的儿童/环境画面', 'OCR 识别结果'],
    storage: '会话中附带的图片随会话保存在服务端工作区；仅用于 OCR 的请求图片在内存中转发，不单独落盘',
    retentionDays: 180,
    retentionNote: '随所属会话保存，最长 180 天；删除会话、孩子或账号时一并清理；OCR 原始图片不单独保存',
    autoPurge: false,
    deleteScopes: ['session', 'child', 'account']
  },
  voice: {
    type: 'voice',
    label: '语音',
    level: 'highly_sensitive',
    levelLabel: SENSITIVITY_LEVELS.highly_sensitive.label,
    fields: ['语音文件', '语音转写文本'],
    storage: '当前版本未接入服务端语音存储，不保存语音文件',
    retentionDays: 0,
    retentionNote: '当前不落盘、不长期保存；如后续接入，只能作为一次性转写输入且不写入历史记录',
    autoPurge: false,
    deleteScopes: ['session', 'child', 'account']
  },
  exportFile: {
    type: 'exportFile',
    label: '导出文件',
    level: 'highly_sensitive',
    levelLabel: SENSITIVITY_LEVELS.highly_sensitive.label,
    fields: ['导出标题', '导出正文', '孩子化名/观察记录/成长档案摘录', '下载账号与审计记录'],
    storage: '服务端 exports/<账号>/<导出ID>.md，仅当前登录账号可下载；下载到本机后的副本由教师自行保管',
    retentionDays: EXPORT_RETENTION_DAYS,
    retentionNote: `服务端导出文件保留 ${EXPORT_RETENTION_DAYS} 天，超期自动清理；删除会话/孩子/账号时同步删除相关导出`,
    autoPurge: true,
    deleteScopes: ['session', 'child', 'account']
  }
};

export const SENSITIVE_DATA_TYPES = Object.keys(DATA_POLICY) as SensitiveDataType[];

export function getDataPolicyCatalog(): {
  exportedAt: string;
  exportRetentionDays: number;
  levels: SensitivityLevelMeta[];
  entries: DataPolicyEntry[];
} {
  return {
    exportedAt: new Date().toISOString(),
    exportRetentionDays: EXPORT_RETENTION_DAYS,
    levels: Object.values(SENSITIVITY_LEVELS).sort((a, b) => a.rank - b.rank),
    entries: SENSITIVE_DATA_TYPES.map((key) => DATA_POLICY[key])
  };
}

export interface DetectedSensitiveField {
  type: SensitiveDataType;
  label: string;
  level: SensitivityLevel;
}

/**
 * 导出前粗粒度字段探测：只返回“可能包含哪些敏感类型”，不返回原文。
 * 用于确认卡片展示，不替代教师的最终确认。
 */
export function detectSensitiveFieldsForExport(input: {
  title?: string;
  content?: string;
  childAlias?: string;
  hasObservation?: boolean;
  hasArchive?: boolean;
  hasLesson?: boolean;
}): DetectedSensitiveField[] {
  const text = `${input.title ?? ''}\n${input.content ?? ''}`;
  const found: SensitiveDataType[] = [];
  if (input.childAlias || /孩子|幼儿|儿童|化名|观察对象/.test(text)) found.push('childAlias');
  if (input.hasObservation || /观察记录|行为表现|能力分析|家园沟通|IEP|个别化/.test(text)) found.push('observationRecord');
  if (input.hasArchive || /成长档案|档案/.test(text)) found.push('archive');
  if (input.hasLesson || /教案|活动目标|活动过程|玩教具/.test(text)) found.push('observationRecord');
  if (found.length === 0) found.push('exportFile');
  return Array.from(new Set(found)).map((type) => ({
    type,
    label: DATA_POLICY[type].label,
    level: DATA_POLICY[type].level
  }));
}