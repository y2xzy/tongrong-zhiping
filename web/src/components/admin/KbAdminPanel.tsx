import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileText,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Trash2,
  UploadCloud,
  XCircle
} from 'lucide-react';
import {
  KbAdminApiError,
  confirmPendingKb,
  deleteSharedKb,
  getPendingKbDetail,
  listKbCategories,
  listPendingKb,
  listSharedKb,
  rejectPendingKb,
  uploadKbFile,
  type KbPendingItem,
  type ManagementCategoryKey,
  type ManagementCategoryMeta,
  type SharedEntryRow
} from '../../lib/kbAdminClient';

interface KbAdminPanelProps {
  onToast: (msg: string) => void;
}

type PendingTab = 'pending_review' | 'needs_attention' | 'approved' | 'rejected';

const inputCls =
  'min-h-[40px] rounded-xl border border-[rgba(28,43,37,0.14)] bg-white px-3 text-[13.5px] text-[#1C2B25] focus:border-[#2B6E57] focus:outline-none';

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const KB_CATEGORY_CHIPS: Array<{ key: string; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'policy', label: '政策法规 / 发展指南' },
  { key: 'observation', label: '评估观察' },
  { key: 'curriculum', label: '课程与活动' },
  { key: 'case', label: '案例 / 家园沟通' },
  { key: 'theory', label: '理论' },
  { key: 'custom', label: '园本经验 / 补充' }
];

const PENDING_TABS: Array<{ key: PendingTab; label: string }> = [
  { key: 'pending_review', label: '待确认' },
  { key: 'needs_attention', label: '无法解析（待处理区）' },
  { key: 'approved', label: '已入库' },
  { key: 'rejected', label: '已驳回' }
];

/** 开发者后台 · 知识库管理：上传解析 → 脱敏/分类/查重/敏感标记 → 人工确认入库 → 分类分页查看与删除。 */
export const KbAdminPanel: React.FC<KbAdminPanelProps> = ({ onToast }) => {
  const [categories, setCategories] = useState<ManagementCategoryMeta[]>([]);
  const [pendingTab, setPendingTab] = useState<PendingTab>('pending_review');
  const [pendingItems, setPendingItems] = useState<KbPendingItem[]>([]);
  const [counts, setCounts] = useState({ pending_review: 0, needs_attention: 0, approved: 0, rejected: 0 });
  const [pendingLoading, setPendingLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [detail, setDetail] = useState<Record<string, KbPendingItem>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [categoryChoice, setCategoryChoice] = useState<Record<string, ManagementCategoryKey>>({});
  const [ackChoice, setAckChoice] = useState<Record<string, boolean>>({});
  const [titleDraft, setTitleDraft] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectDraft, setRejectDraft] = useState<Record<string, string>>({});

  const [listCategory, setListCategory] = useState('all');
  const [listQuery, setListQuery] = useState('');
  const [listPage, setListPage] = useState(1);
  const [listData, setListData] = useState<{
    items: SharedEntryRow[];
    total: number;
    page: number;
    pageSize: number;
    categoryCounts: Record<string, number>;
  }>({ items: [], total: 0, page: 1, pageSize: 10, categoryCounts: {} });
  const [listLoading, setListLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const sharedCategories = categories.filter((c) => c.key !== 'personal');

  const loadPending = useCallback(async (tab: PendingTab) => {
    setPendingLoading(true);
    try {
      const res = await listPendingKb(tab);
      setPendingItems(res.items);
      setCounts(res.counts);
    } catch (err) {
      onToast(err instanceof KbAdminApiError ? err.message : '待处理列表加载失败');
    } finally {
      setPendingLoading(false);
    }
  }, [onToast]);

  const loadShared = useCallback(async (category: string, q: string, page: number) => {
    setListLoading(true);
    try {
      const res = await listSharedKb({ category, q, page, pageSize: 10 });
      setListData(res);
    } catch (err) {
      onToast(err instanceof KbAdminApiError ? err.message : '共享库列表加载失败');
    } finally {
      setListLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void (async () => {
      try {
        const list = await listKbCategories();
        setCategories(list);
      } catch {
        // 分类读取失败时仍加载列表
      }
    })();
  }, []);

  useEffect(() => {
    void loadPending(pendingTab);
  }, [loadPending, pendingTab]);

  useEffect(() => {
    void loadShared(listCategory, listQuery, listPage);
  }, [loadShared, listCategory, listQuery, listPage]);

  const handleUpload = async (file: File | null | undefined) => {
    if (!file || uploading) return;
    setUploading(true);
    setUploadError(null);
    try {
      const item = await uploadKbFile(file);
      if (item.status === 'needs_attention') {
        onToast(`「${item.fileName}」无法解析，已放进待处理区（${item.needsAttentionReason || '无法解析'}）`);
        setPendingTab('needs_attention');
      } else {
        onToast(`「${item.fileName}」已解析并放进待处理区，请核对后确认入库`);
        setPendingTab('pending_review');
      }
      void loadPending(item.status === 'needs_attention' ? 'needs_attention' : 'pending_review');
    } catch (err) {
      setUploadError(err instanceof KbAdminApiError ? err.message : '上传失败，请稍后再试。');
    } finally {
      setUploading(false);
    }
  };

  const toggleDetail = async (id: string) => {
    if (expandedId === id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(id);
    if (!detail[id]) {
      try {
        const full = await getPendingKbDetail(id);
        setDetail((prev) => ({ ...prev, [id]: full }));
      } catch (err) {
        onToast(err instanceof KbAdminApiError ? err.message : '正文预览读取失败');
      }
    }
  };

  const needsAck = (item: KbPendingItem): boolean =>
    item.flags.personalInfo.length > 0 ||
    item.flags.sensitiveTerms.length > 0 ||
    item.flags.duplicateOf !== null ||
    Boolean(item.flags.copyrightNotice);

  const handleConfirm = async (item: KbPendingItem) => {
    if (busyId) return;
    const category = categoryChoice[item.id] ?? item.categorySuggestion ?? undefined;
    if (!category) {
      onToast('请先选择入库分类');
      return;
    }
    if (needsAck(item) && !ackChoice[item.id]) {
      onToast('这条内容带有提示，请先勾选“已核查并确认入库”');
      return;
    }
    setBusyId(item.id);
    try {
      const res = await confirmPendingKb(item.id, {
        category,
        title: (titleDraft[item.id] ?? item.title).trim() || item.title,
        acknowledgeFlags: ackChoice[item.id] === true
      });
      onToast(`已确认入库（${res.chunks} 条），现在可以被检索到`);
      setExpandedId(null);
      void loadPending(pendingTab);
      setListPage(1);
      void loadShared(listCategory, listQuery, 1);
    } catch (err) {
      onToast(err instanceof KbAdminApiError ? err.message : '确认入库失败，请稍后再试。');
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (item: KbPendingItem) => {
    if (busyId) return;
    setBusyId(item.id);
    try {
      await rejectPendingKb(item.id, rejectDraft[item.id] ?? '');
      onToast('已驳回，这条内容不会进入检索库');
      setExpandedId(null);
      void loadPending(pendingTab);
    } catch (err) {
      onToast(err instanceof KbAdminApiError ? err.message : '驳回失败，请稍后再试。');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (entry: SharedEntryRow) => {
    if (deletingId) return;
    setDeletingId(entry.entryId);
    try {
      await deleteSharedKb(entry.source === 'approved' ? entry.docId : entry.entryId);
      onToast(`已删除「${entry.docTitle || entry.title}」，删除后检索不到`);
      setConfirmDeleteId(null);
      void loadShared(listCategory, listQuery, listPage);
    } catch (err) {
      onToast(err instanceof KbAdminApiError ? err.message : '删除失败，请稍后再试。');
    } finally {
      setDeletingId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(listData.total / listData.pageSize));

  return (
    <div className="space-y-6">
      {/* 上传 */}
      <section className="rounded-2xl border border-[rgba(28,43,37,0.10)] bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[15px] font-semibold text-[#1C2B25]">上传知识文件</h3>
            <p className="mt-0.5 text-[13px] leading-5 text-[#53635C]">
              支持 txt / md / pdf / docx（单文件 ≤ 3MB）。系统会自动做脱敏检查、分类建议、摘要建议、重复检测和敏感标记；<strong>确认入库前不会进入检索库</strong>。
            </p>
          </div>
          <label
            className={`inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 rounded-xl px-4 text-[14px] font-semibold text-white ${
              uploading ? 'bg-[#2B6E57]/60' : 'bg-[#2B6E57] hover:bg-[#215744]'
            }`}
          >
            {uploading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <UploadCloud className="h-4 w-4" aria-hidden="true" />}
            {uploading ? '正在解析…' : '选择文件上传'}
            <input
              type="file"
              accept=".txt,.md,.markdown,.pdf,.docx"
              className="hidden"
              disabled={uploading}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                void handleUpload(file);
              }}
            />
          </label>
        </div>
        {uploadError && <p className="text-[13px] text-[#C96432]">{uploadError}</p>}
      </section>

      {/* 待处理区 */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[15px] font-semibold text-[#1C2B25]">待处理区 / 人工确认</h3>
          <button
            type="button"
            onClick={() => void loadPending(pendingTab)}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg px-2.5 text-[13px] text-[#53635C] hover:bg-[#F2EDE2]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${pendingLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            刷新
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="待处理区状态">
          {PENDING_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={pendingTab === tab.key}
              onClick={() => setPendingTab(tab.key)}
              className={`min-h-[34px] rounded-lg px-3 text-[13px] font-medium transition-colors ${
                pendingTab === tab.key ? 'bg-[#2B6E57] text-white' : 'bg-white text-[#53635C] hover:text-[#1C2B25]'
              }`}
            >
              {tab.label}（{counts[tab.key]}）
            </button>
          ))}
        </div>

        {pendingLoading ? (
          <div className="flex items-center gap-2 p-4 text-sm text-[#53635C]" role="status">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            正在加载…
          </div>
        ) : pendingItems.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-[rgba(28,43,37,0.16)] p-5 text-center text-[13.5px] text-[#72827B]">
            这里暂时没有内容。
          </p>
        ) : (
          <div className="space-y-3">
            {pendingItems.map((item) => {
              const expanded = expandedId === item.id;
              const full = detail[item.id];
              const editable = item.status === 'pending_review';
              const flags = item.flags;
              const hasFlags = needsAck(item);
              const chosenCategory = categoryChoice[item.id] ?? item.categorySuggestion ?? '';
              return (
                <article key={item.id} className="rounded-2xl border border-[rgba(28,43,37,0.10)] bg-white p-4 space-y-3" data-testid="kb-pending-item">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <FileText className="h-4 w-4 shrink-0 text-[#367699]" aria-hidden="true" />
                        <span className="truncate text-[14.5px] font-semibold text-[#1C2B25]">{item.title}</span>
                        <span className="rounded bg-[#E7E1D5] px-1.5 py-0.5 text-[11px] text-[#53635C]">{item.fileType}</span>
                        {item.status === 'needs_attention' && (
                          <span className="rounded bg-[#FCF0E8] px-1.5 py-0.5 text-[11px] font-medium text-[#C96432]">无法解析</span>
                        )}
                        {item.status === 'approved' && (
                          <span className="rounded bg-[#E5F2EC] px-1.5 py-0.5 text-[11px] font-medium text-[#2B6E57]">已入库</span>
                        )}
                        {item.status === 'rejected' && (
                          <span className="rounded bg-[#F2EDE2] px-1.5 py-0.5 text-[11px] font-medium text-[#72827B]">已驳回</span>
                        )}
                      </div>
                      <p className="mt-1 text-[12.5px] text-[#72827B]">
                        {item.fileName} · {item.charCount} 字 · 上传于 {formatTime(item.createdAt)} · {item.createdBy.displayName || item.createdBy.username}
                        {item.reviewedBy ? ` · 处理人 ${item.reviewedBy.displayName || item.reviewedBy.username}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void toggleDetail(item.id)}
                      className="min-h-[32px] rounded-lg border border-[rgba(28,43,37,0.14)] px-2.5 text-[12.5px] text-[#53635C] hover:border-[#2B6E57] hover:text-[#2B6E57]"
                    >
                      {expanded ? '收起正文' : '查看脱敏正文'}
                    </button>
                  </div>

                  {item.status === 'needs_attention' ? (
                    <p className="rounded-xl bg-[#FCF0E8] p-3 text-[13px] text-[#1C2B25]">
                      {item.needsAttentionReason || '无法解析：未提取到可用文字（可能是扫描件）'}。请转换为可复制文字的 txt / docx 后重新上传，本条不能直接入库。
                    </p>
                  ) : (
                    item.status !== 'rejected' && (
                      <p className="rounded-xl bg-[#FBF8F2] p-3 text-[13px] leading-6 text-[#53635C]">
                        <span className="font-medium text-[#1C2B25]">摘要建议：</span>
                        {item.summary || '—'}
                      </p>
                    )
                  )}

                  {hasFlags && (
                    <ul className="space-y-1 rounded-xl border border-[#C96432]/25 bg-[#FCF0E8]/60 p-3 text-[12.5px] text-[#1C2B25]">
                      {flags.personalInfo.map((hit) => (
                        <li key={hit.rule} className="flex items-start gap-1.5">
                          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#C96432]" aria-hidden="true" />
                          <span>
                            已脱敏 {hit.label} × {hit.count}（样例：{hit.sample}）
                          </span>
                        </li>
                      ))}
                      {flags.sensitiveTerms.length > 0 && (
                        <li className="flex items-start gap-1.5">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#C96432]" aria-hidden="true" />
                          <span>含敏感词：{flags.sensitiveTerms.join('、')}（入库后教师端默认不可见）</span>
                        </li>
                      )}
                      {flags.duplicateOf && (
                        <li className="flex items-start gap-1.5">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#C96432]" aria-hidden="true" />
                          <span>
                            疑似重复：与{flags.duplicateOf.scope === 'shared' ? '共享库' : '待处理区'}《{flags.duplicateOf.title}》内容相同
                          </span>
                        </li>
                      )}
                      {flags.copyrightNotice && (
                        <li className="flex items-start gap-1.5">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#C96432]" aria-hidden="true" />
                          <span>{flags.copyrightNotice}</span>
                        </li>
                      )}
                    </ul>
                  )}

                  {expanded && (
                    <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-xl border border-[rgba(28,43,37,0.10)] bg-[#FBF8F2] p-3 text-[13px] leading-6 text-[#1C2B25]">
                      {full ? full.fullText || full.previewText || '（无正文）' : '正在读取正文…'}
                    </div>
                  )}

                  {editable && (
                    <div className="space-y-2.5 border-t border-[rgba(28,43,37,0.08)] pt-3">
                      <div className="flex flex-wrap items-end gap-2.5">
                        <label className="block">
                          <span className="mb-1 block text-[12.5px] text-[#53635C]">入库分类（系统建议，可人工修改）</span>
                          <select
                            aria-label="入库分类"
                            value={chosenCategory}
                            onChange={(e) => setCategoryChoice((prev) => ({ ...prev, [item.id]: e.target.value as ManagementCategoryKey }))}
                            className={inputCls}
                          >
                            <option value="">请选择分类</option>
                            {sharedCategories.map((c) => (
                              <option key={c.key} value={c.key}>
                                {c.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="block min-w-[180px] flex-1">
                          <span className="mb-1 block text-[12.5px] text-[#53635C]">标题</span>
                          <input
                            type="text"
                            aria-label="入库标题"
                            value={titleDraft[item.id] ?? item.title}
                            onChange={(e) => setTitleDraft((prev) => ({ ...prev, [item.id]: e.target.value }))}
                            className={`${inputCls} w-full`}
                          />
                        </label>
                      </div>
                      <p className="text-[12.5px] text-[#53635C]">
                        {item.categorySuggestion
                          ? `分类建议：${categories.find((c) => c.key === item.categorySuggestion)?.label ?? item.categorySuggestion}${
                              item.categoryReasons.length ? `（${item.categoryReasons.join('，')}）` : ''
                            }`
                          : '分类建议：未命中关键词，请人工选择。'}
                      </p>
                      {hasFlags && (
                        <label className="flex items-center gap-2 text-[13px] text-[#1C2B25]">
                          <input
                            type="checkbox"
                            checked={ackChoice[item.id] === true}
                            onChange={(e) => setAckChoice((prev) => ({ ...prev, [item.id]: e.target.checked }))}
                            className="h-4 w-4 accent-[#2B6E57]"
                          />
                          我已核查并确认入库（已核对隐私、敏感、重复与版权提示）
                        </label>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => void handleConfirm(item)}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#2B6E57] px-3.5 text-[13.5px] font-semibold text-white hover:bg-[#215744] disabled:opacity-60"
                        >
                          {busyId === item.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
                          确认入库
                        </button>
                        <input
                          type="text"
                          aria-label="驳回原因"
                          placeholder="驳回原因（选填）"
                          value={rejectDraft[item.id] ?? ''}
                          onChange={(e) => setRejectDraft((prev) => ({ ...prev, [item.id]: e.target.value }))}
                          className={`${inputCls} min-w-[160px] flex-1`}
                        />
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => void handleReject(item)}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[rgba(28,43,37,0.14)] px-3.5 text-[13.5px] font-medium text-[#53635C] hover:border-[#C96432] hover:text-[#C96432] disabled:opacity-60"
                        >
                          <XCircle className="h-4 w-4" aria-hidden="true" />
                          驳回
                        </button>
                      </div>
                    </div>
                  )}

                  {item.status === 'approved' && (
                    <p className="text-[12.5px] text-[#53635C]">
                      最终分类：{categories.find((c) => c.key === item.categoryFinal)?.label ?? item.categoryFinal ?? '—'}
                      {item.approvedDocId ? ` · 条目编号 ${item.approvedDocId}` : ''}
                    </p>
                  )}
                  {item.status === 'rejected' && item.rejectReason && (
                    <p className="text-[12.5px] text-[#72827B]">驳回原因：{item.rejectReason}</p>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* 共享库浏览 */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[15px] font-semibold text-[#1C2B25]">共享知识库 · 按分类分页查看</h3>
          <input
            type="search"
            aria-label="搜索共享库"
            placeholder="搜标题或内容关键词"
            value={listQuery}
            onChange={(e) => {
              setListQuery(e.target.value);
              setListPage(1);
            }}
            className={`${inputCls} w-56`}
          />
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="共享库分类">
          {KB_CATEGORY_CHIPS.map((chip) => (
            <button
              key={chip.key}
              type="button"
              aria-pressed={listCategory === chip.key}
              onClick={() => {
                setListCategory(chip.key);
                setListPage(1);
              }}
              className={`min-h-[32px] rounded-lg px-2.5 text-[12.5px] font-medium transition-colors ${
                listCategory === chip.key ? 'bg-[#2B6E57] text-white' : 'bg-white text-[#53635C] hover:text-[#1C2B25]'
              }`}
            >
              {chip.label}
              {chip.key !== 'all' && listData.categoryCounts[chip.key] !== undefined ? `（${listData.categoryCounts[chip.key]}）` : ''}
            </button>
          ))}
        </div>

        <div className="overflow-hidden rounded-2xl border border-[rgba(28,43,37,0.10)] bg-white">
          {listLoading ? (
            <div className="flex items-center gap-2 p-4 text-sm text-[#53635C]" role="status">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              正在加载共享库…
            </div>
          ) : listData.items.length === 0 ? (
            <p className="p-5 text-center text-[13.5px] text-[#72827B]">该条件下没有条目。</p>
          ) : (
            <ul className="divide-y divide-[rgba(28,43,37,0.08)]">
              {listData.items.map((entry) => (
                <li key={entry.entryId} className="flex items-start justify-between gap-3 px-3.5 py-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[13.5px] font-semibold text-[#1C2B25]">{entry.title}</span>
                      <span className="rounded bg-[#EAF3F7] px-1.5 py-0.5 text-[11px] text-[#367699]">{entry.sourceLabel}</span>
                      <span className="rounded bg-[#E7E1D5] px-1.5 py-0.5 text-[11px] text-[#53635C]">{entry.categoryLabel}</span>
                      {entry.sensitive && <span className="rounded bg-[#FCF0E8] px-1.5 py-0.5 text-[11px] text-[#C96432]">敏感</span>}
                      {entry.year && <span className="text-[11px] text-[#72827B]">{entry.year}</span>}
                    </div>
                    <p className="mt-1 text-[12.5px] leading-5 text-[#53635C]">{entry.snippet}</p>
                    <p className="mt-0.5 text-[11.5px] text-[#72827B]">文档：{entry.docTitle} · 编号 {entry.entryId}</p>
                  </div>
                  {entry.removable ? (
                    confirmDeleteId === entry.entryId ? (
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={deletingId === entry.entryId}
                          onClick={() => void handleDelete(entry)}
                          className="min-h-[32px] rounded-lg bg-[#C96432] px-2.5 text-[12.5px] font-semibold text-white hover:bg-[#AE4F22] disabled:opacity-60"
                        >
                          {deletingId === entry.entryId ? '删除中…' : '确认删除'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="min-h-[32px] rounded-lg px-2 text-[12.5px] text-[#53635C] hover:bg-[#F2EDE2]"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        aria-label={`删除：${entry.title}`}
                        onClick={() => setConfirmDeleteId(entry.entryId)}
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#72827B] hover:bg-[#FCF0E8] hover:text-[#C96432]"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )
                  ) : (
                    <span className="shrink-0 text-[11.5px] text-[#72827B]">内置只读</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-center justify-between border-t border-[rgba(28,43,37,0.08)] px-3.5 py-2.5 text-[12.5px] text-[#53635C]">
            <span>
              共 {listData.total} 条 · 第 {listData.page} / {totalPages} 页
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={listData.page <= 1}
                onClick={() => setListPage((p) => Math.max(1, p - 1))}
                className="inline-flex min-h-[32px] items-center gap-0.5 rounded-lg border border-[rgba(28,43,37,0.12)] px-2 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                上一页
              </button>
              <button
                type="button"
                disabled={listData.page >= totalPages}
                onClick={() => setListPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex min-h-[32px] items-center gap-0.5 rounded-lg border border-[rgba(28,43,37,0.12)] px-2 disabled:opacity-40"
              >
                下一页
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};