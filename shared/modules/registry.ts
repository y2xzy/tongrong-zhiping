import type { ModuleRegistryItem } from '../types';

export const MODULE_REGISTRY: ModuleRegistryItem[] = [
  {
    id: 'lesson-optimizer',
    title: '融合教案评估与优化',
    subtitle: '课前备课 · 拍照/Word 传教案 · 先析优点再改缺点',
    stageTag: '课前备课',
    status: 'active',
    iconName: 'BookOpenCheck',
    description:
      '识别纸质拍照或 Word 原教案，先肯定优点再定位对特殊儿童不够友好的缺点，生成保留原结构的分层融合教案，并可一键推导配套 3D 玩教具。'
  },
  {
    id: 'observation-tracker',
    title: '游戏观察与因材施教',
    subtitle: '课后追踪 · 发展水平与状态阶段 · 前后复评对比',
    stageTag: '课后追踪',
    status: 'active',
    iconName: 'ClipboardCheck',
    description:
      '围绕幼儿园以游戏为主的日常场景，分析幼儿发展水平与特殊儿童所处状态阶段，产出 5 环节因材施教策略、温和家园话术与前后复评雷达图对比。'
  },
  {
    id: 'toy-3d-studio',
    title: '玩教具与 3D 图纸生成',
    subtitle: '教具赋能 · 按教案出图 · STL/三视图与安全校验',
    stageTag: '教具赋能',
    status: 'active',
    iconName: 'Box',
    description:
      '主要依据教师教案（也可结合儿童特殊需求微调）生成融合玩教具方案、实时 3D 模型预览、2D 工程三视图与可切片 .STL 文件，强制执行 GB 6675.2 ≥35mm 防吞咽校验。'
  },
  {
    id: 'digital-human-lessons',
    title: '教学 IP 数字人微课联动',
    subtitle: 'V2 扩展预留 · 示范微课与教师带教（后续迭代）',
    stageTag: '后续扩展',
    status: 'planned',
    iconName: 'Sparkles',
    description:
      '已在架构注册表中预留插槽，待初赛后按团队迭代计划接入教学 IP 数字人动作与语音示范微课。'
  },
  {
    id: 'printer-direct-link',
    title: '3D 打印机硬件直连下发',
    subtitle: 'V2 扩展预留 · 局域网切片直打（暂用线下切片打印）',
    stageTag: '后续扩展',
    status: 'planned',
    iconName: 'Printer',
    description:
      '当前阶段输出标准 .STL 模型与三视图供线下拷入 3D 打印机制作，硬件远程直连接口已预留于后续版本。'
  }
];
