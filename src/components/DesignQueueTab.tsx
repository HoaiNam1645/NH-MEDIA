import React, { useEffect, useMemo, useState } from 'react';
import CachedImage from './datatable/CachedImage';
import { Record as OrderRecord } from '../types';
import { getHighResImageUrl } from '../utils/imageUtils';
import { decodeHTMLEntities } from '../utils/htmlDecode';
import { ORDER_STATUS_CLASSES, ORDER_STATUS_LABELS } from '../constants/orderStatus';
import { Product, fetchDesignProducts } from '../services/productService';
import { updateOrderFields } from '../services/firebaseService';
import { useDashboard } from '../contexts/DashboardContext';
import { useNotification } from '../contexts/NotificationContext';
import { DesignType, designRequestsOf, designTypeForItem, designTypesOf, hasDesignRequestForItem, makeDesignItemKey, preferredDesignProduct, designFileCountOf } from '../utils/designItems';

type DesignView = 'all' | 'unclassified' | 'missing' | 'overdue' | 'team' | 'outsource';
type DesignStage = 'missing-folder' | 'folder-only' | 'completed';
const DESIGN_OVERDUE_MS = 2 * 24 * 60 * 60 * 1000;
const TERMINAL_STATUSES = new Set(['SHIPPED', 'CANCELLED', 'REFUND']);

type DesignTask = {
  key: string;
  recordId: string;
  orderId: string;
  productName: string;
  variant: string;
  personalization: string;
  orderNote: string;
  quantity: number;
  image?: string;
  account: string;
  status: string;
  dtLocal: string;
  designItemKey: string;
  designType: DesignType | null;
  requested: boolean;
  requestedAt?: string;
  match?: Product;
};

const fmtTime = (iso: string, timeZone: string) => {
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
};

const formatOverdueTime = (milliseconds: number): string => {
  const hours = Math.max(1, Math.floor(milliseconds / (60 * 60 * 1000)));
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  if (days === 0) return `${hours} giờ`;
  return remainingHours > 0 ? `${days} ngày ${remainingHours} giờ` : `${days} ngày`;
};

const DesignQueueTab: React.FC<{
  records: OrderRecord[];
  timeZone: string;
  onViewOrderDetails: (recordId: string) => void;
}> = ({ records, timeZone, onViewOrderDetails }) => {
  const { setRecords } = useDashboard();
  const { addNotification } = useNotification();
  const [products, setProducts] = useState<Product[] | null>(null);
  const [activeView, setActiveViewState] = useState<DesignView>(() => {
    try { const v = localStorage.getItem('designQueue.activeView'); return (['all', 'unclassified', 'missing', 'overdue', 'team', 'outsource'] as string[]).includes(v || '') ? v as DesignView : 'missing'; } catch { return 'missing'; }
  });
  const setActiveView = (view: DesignView) => {
    setActiveViewState(view);
    try { localStorage.setItem('designQueue.activeView', view); } catch { /* ignore */ }
  };
  const [search, setSearch] = useState('');
  const [designStageFilter, setDesignStageFilter] = useState<'all' | DesignStage>('all');
  const [uploaderFilter, setUploaderFilter] = useState('all');
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [pendingTask, setPendingTask] = useState<DesignTask | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [designClock, setDesignClock] = useState(() => Date.now());

  const tasks = useMemo<DesignTask[]>(() => records
    .filter((record) => record.kind === 'order' && record.id && record.order_id)
    .flatMap((record) => {
      const items = record.details?.items?.length
        ? record.details.items
        : [{ name: record.product_name || 'Untitled product', variant: '', personalization: '', quantity: 1, image: undefined }];

      return items.map((item, index) => {
        const designItemKey = makeDesignItemKey(record.id, index);
        return {
          key: `${record.id}-${index}`,
          recordId: record.id!,
          orderId: record.order_id || 'N/A',
          productName: decodeHTMLEntities(item.name || record.product_name || 'Untitled product'),
          variant: decodeHTMLEntities(item.variant || ''),
          personalization: item.personalization || '',
          orderNote: String((record.details as any)?.orderNote || '').trim(),
          quantity: item.quantity || 1,
          image: getHighResImageUrl(item.image),
          account: record.account,
          status: record.order_status || 'NEW',
          dtLocal: record.dt_local,
          designItemKey,
          designType: designTypeForItem(record.details, designItemKey),
          requested: hasDesignRequestForItem(record.details, designItemKey),
          requestedAt: designRequestsOf(record.details)[designItemKey],
        };
      });
    }), [records]);

  useEffect(() => {
    let cancelled = false;
    const load = (initial: boolean) => fetchDesignProducts()
      .then((items) => { if (!cancelled) setProducts(items); })
      .catch(() => { if (!cancelled && initial) setProducts([]); });
    void load(true);
    const onVisible = () => { if (document.visibilityState === 'visible') void load(false); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { cancelled = true; document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setDesignClock(Date.now()), 60 * 1000);
    return () => window.clearInterval(timer);
  }, []);

  const tasksWithFolders = useMemo(() => tasks.map((task) => {
    const match = preferredDesignProduct(products || [], task.designItemKey);
    const hasDesignFiles = (match ? designFileCountOf(match) : 0) > 0;
    const designUploader = hasDesignFiles
      ? (match?.fileUploadedByEmail || match?.createdByEmail || '')
      : (match?.createdByEmail || '');
    const overdueAnchor = match?.createdAt || task.requestedAt || task.dtLocal;
    const anchorTime = new Date(overdueAnchor).getTime();
    const overdueMs = !hasDesignFiles && !TERMINAL_STATUSES.has(task.status) && Number.isFinite(anchorTime)
      ? Math.max(0, designClock - anchorTime - DESIGN_OVERDUE_MS)
      : 0;
    const designStage: DesignStage = hasDesignFiles ? 'completed' : match ? 'folder-only' : 'missing-folder';
    return { ...task, match, overdueMs, hasDesignFiles, designUploader, designStage };
  }), [tasks, products, designClock]);

  const designUploaders = useMemo(() => [...new Set(tasksWithFolders
    .map((task) => task.designUploader)
    .filter(Boolean))].sort((a, b) => a.localeCompare(b)), [tasksWithFolders]);

  const tasksForStageCounts = useMemo(() => {
    const query = search.trim().toLowerCase();
    return tasksWithFolders
      .filter((task) => uploaderFilter === 'all' || task.designUploader === uploaderFilter)
      .filter((task) => !query || task.orderId.toLowerCase().includes(query) || task.productName.toLowerCase().includes(query) || task.account.toLowerCase().includes(query));
  }, [tasksWithFolders, search, uploaderFilter]);

  const designStageOptions = useMemo(() => {
    const counts = tasksForStageCounts.reduce<Record<DesignStage, number>>((result, task) => {
      result[task.designStage] += 1;
      return result;
    }, { 'missing-folder': 0, 'folder-only': 0, completed: 0 });
    return [
      { value: 'missing-folder' as const, label: 'Chưa có folder', count: counts['missing-folder'] },
      { value: 'folder-only' as const, label: 'Đã có folder', count: counts['folder-only'] },
      { value: 'completed' as const, label: 'Đã hoàn thành', count: counts.completed },
    ];
  }, [tasksForStageCounts]);

  const filteredTasks = useMemo(() => {
    const query = search.trim().toLowerCase();
    return tasksWithFolders
      .filter((task) => designStageFilter === 'all' || task.designStage === designStageFilter)
      .filter((task) => uploaderFilter === 'all' || task.designUploader === uploaderFilter)
      .filter((task) => !query || task.orderId.toLowerCase().includes(query) || task.productName.toLowerCase().includes(query) || task.account.toLowerCase().includes(query));
  }, [tasksWithFolders, designStageFilter, search, uploaderFilter]);

  // Tab totals represent the same filtered dataset as the cards below.
  const missingTasks = useMemo(() => filteredTasks.filter((task) => !TERMINAL_STATUSES.has(task.status) && !task.hasDesignFiles), [filteredTasks]);
  const overdueTasks = useMemo(() => filteredTasks.filter((task) => task.overdueMs > 0), [filteredTasks]);
  const allDesignTasks = useMemo(() => filteredTasks.filter((task) => !!task.match), [filteredTasks]);
  const unclassifiedTasks = useMemo(() => allDesignTasks.filter((task) => !task.designType), [allDesignTasks]);
  const teamTasks = useMemo(() => filteredTasks.filter((task) => task.designType === 'TEAM'), [filteredTasks]);
  const outsourceTasks = useMemo(() => filteredTasks.filter((task) => task.designType === 'OUTSOURCE'), [filteredTasks]);

  const activeTasks = activeView === 'all'
    ? allDesignTasks
    : activeView === 'unclassified'
      ? unclassifiedTasks
      : activeView === 'missing'
        ? missingTasks
        : activeView === 'overdue'
          ? overdueTasks
          : activeView === 'team'
            ? teamTasks
            : outsourceTasks;
  const visibleTasks = useMemo(() => {
    return [...activeTasks].sort((a, b) => new Date(b.dtLocal).getTime() - new Date(a.dtLocal).getTime());
  }, [activeTasks]);

  const openDesign = (task: DesignTask) => {
    const params = new URLSearchParams({ designOrder: task.recordId, designItem: task.designItemKey });
    const url = task.match
      ? `/products/c/${task.match.categoryId || 'uncategorized'}/f/${task.match.id}?${params.toString()}`
      : `/products?design=${encodeURIComponent(task.productName)}&${params.toString()}`;
    window.open(url, '_blank', 'noopener');
  };

  const assignDesign = async (task: DesignTask, designType: DesignType) => {
    const record = records.find((item) => item.id === task.recordId);
    if (!record) return;
    setAssigning(true);
    try {
      const previousRequests = designRequestsOf(record.details);
      const previousTypes = designTypesOf(record.details);
      const previousOrderNote = String((record.details as any)?.orderNote || '').trim();
      const outsourceOrderNote = previousOrderNote.toLocaleLowerCase('vi').includes('des làm ngoài')
        ? previousOrderNote
        : [previousOrderNote, 'des làm ngoài'].filter(Boolean).join('\n');
      const now = new Date().toISOString();
      const details = {
        ...((record.details || {}) as any),
        designRequestedAt: now,
        designRequests: { ...previousRequests, [task.designItemKey]: now },
        designTypes: { ...previousTypes, [task.designItemKey]: designType },
        ...(designType === 'OUTSOURCE' ? { orderNote: outsourceOrderNote } : {}),
      };
      await updateOrderFields(task.recordId, { details });
      setRecords((current) => current.map((item) => item.id === task.recordId ? { ...item, details } : item));
      setPendingTask(null);
      openDesign({ ...task, designType });
    } catch (error) {
      console.error('Failed to assign design:', error);
      addNotification('Không thể phân loại Design. Vui lòng thử lại.', 'error');
    } finally {
      setAssigning(false);
    }
  };

  const views: { key: DesignView; label: string; description: string; count: number }[] = [
    { key: 'all', label: 'Tổng Designs', description: 'Item đã có folder Design', count: allDesignTasks.length },
    { key: 'unclassified', label: 'Chưa phân loại', description: 'Có folder/file, chưa chọn loại', count: unclassifiedTasks.length },
    { key: 'missing', label: 'Chưa có Design', description: 'Đơn đang xử lý chưa có file', count: missingTasks.length },
    { key: 'overdue', label: 'Trễ Design', description: 'Quá 2 ngày chưa có file', count: overdueTasks.length },
    { key: 'team', label: 'Team làm', description: 'Design do team phụ trách', count: teamTasks.length },
    { key: 'outsource', label: 'Làm ngoài', description: 'Design giao bên ngoài', count: outsourceTasks.length },
  ];
  const currentView = views.find((view) => view.key === activeView)!;

  return (
    <div className="min-h-full bg-slate-50 p-3 dark:bg-gray-900 sm:p-4 md:p-6">
      <div className="mx-auto max-w-[1600px] space-y-4">
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <div className="border-b border-slate-200 bg-gradient-to-r from-sky-50 via-white to-cyan-50 px-4 py-4 text-slate-900 dark:border-gray-700 dark:from-gray-800 dark:via-gray-800 dark:to-cyan-950/30 dark:text-white sm:px-5 md:px-6">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-cyan-700 dark:text-cyan-300">Design workspace</p>
                <h1 className="mt-1 text-xl font-black tracking-tight md:text-2xl">Quản lý Design</h1>
                <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-300">Theo dõi tiến độ và phân loại Design theo từng item.</p>
              </div>
              <div className="grid w-full gap-2 sm:grid-cols-2 xl:w-auto xl:grid-cols-[12rem_16rem_24rem]">
                <select value={designStageFilter} onChange={(event) => setDesignStageFilter(event.target.value as 'all' | DesignStage)} className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-700 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200 dark:focus:ring-blue-900/40" aria-label="Lọc theo trạng thái Design">
                  <option value="all">Tất cả trạng thái Design ({tasksForStageCounts.length})</option>
                  {designStageOptions.map(({ value, label, count }) => <option key={value} value={value}>{label} ({count})</option>)}
                </select>
                <select value={uploaderFilter} onChange={(event) => setUploaderFilter(event.target.value)} className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-700 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200 dark:focus:ring-blue-900/40" aria-label="Lọc theo người up Design">
                  <option value="all">Tất cả người up Design</option>
                  {designUploaders.map((email) => <option key={email} value={email}>{email}</option>)}
                </select>
                <div className="relative w-full sm:col-span-2 xl:col-span-1">
                  <svg className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
                  <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Tìm order, sản phẩm, shop..." className="h-10 w-full rounded-md border border-slate-300 bg-white pl-10 pr-3 text-sm text-slate-800 outline-none placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:focus:ring-blue-900/40" />
                </div>
              </div>
            </div>
          </div>

          <div className="px-3 pt-1 sm:px-4 md:px-5">
            <div className="overflow-x-auto border-b border-slate-200 dark:border-gray-700">
              <div className="flex min-w-max gap-1" role="tablist" aria-label="Nhóm công việc Design">
                {views.map((view) => {
                  const isActive = activeView === view.key;
                  return (
                    <button key={view.key} type="button" role="tab" aria-selected={isActive} title={view.description} onClick={() => setActiveView(view.key)} className={`relative flex h-12 items-center gap-2 whitespace-nowrap px-3 text-sm font-bold transition sm:px-4 ${isActive ? 'bg-blue-50/70 text-blue-700 dark:bg-blue-950/30 dark:text-blue-300' : 'text-slate-500 hover:bg-slate-50 hover:text-slate-800 dark:text-gray-400 dark:hover:bg-gray-700/50 dark:hover:text-gray-100'}`}>
                      <span>{view.label}</span>
                      <span className={`min-w-6 rounded-md px-1.5 py-0.5 text-center text-xs tabular-nums ${isActive ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-200' : 'bg-slate-100 text-slate-600 dark:bg-gray-700 dark:text-gray-300'}`}>{view.count}</span>
                      {isActive && <span className="absolute inset-x-2 bottom-0 h-0.5 bg-blue-600 dark:bg-blue-400" />}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        <div className="flex min-h-11 flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3 dark:border-gray-700">
          <div className="flex items-baseline gap-2">
            <h2 className="text-base font-black text-slate-900 dark:text-white">{currentView.label}</h2>
            <span className="text-sm text-slate-500 dark:text-gray-400">{visibleTasks.length} item</span>
          </div>
          {(search || designStageFilter !== 'all' || uploaderFilter !== 'all') && <button type="button" onClick={() => { setSearch(''); setDesignStageFilter('all'); setUploaderFilter('all'); }} className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300">Xóa bộ lọc</button>}
        </div>

        {products === null ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2, 3, 4, 5].map((item) => <div key={item} className="h-56 animate-pulse rounded-md bg-slate-200 dark:bg-gray-800" />)}
          </div>
        ) : visibleTasks.length === 0 ? (
          <div className="rounded-md border border-dashed border-slate-300 bg-white px-6 py-16 text-center dark:border-gray-700 dark:bg-gray-800">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-2xl dark:bg-emerald-900/30">✓</div>
            <p className="mt-4 font-bold text-slate-900 dark:text-white">Không có item trong nhóm này</p>
            <p className="mt-1 text-sm text-slate-500 dark:text-gray-400">Thử đổi nhóm hoặc xóa nội dung tìm kiếm.</p>
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {visibleTasks.map((task) => {
              const statusClass = ORDER_STATUS_CLASSES[task.status] || ORDER_STATUS_CLASSES.NEW;
              return (
                <article key={task.key} className={`group flex min-h-[250px] flex-col overflow-hidden rounded-md border bg-white shadow-sm transition hover:shadow-md dark:bg-gray-800 ${task.overdueMs > 0 ? 'border-red-400 ring-1 ring-red-100 hover:border-red-500 dark:border-red-700 dark:ring-red-900/60' : 'border-slate-200 hover:border-slate-300 dark:border-gray-700'}`}>
                  <div className="flex gap-3 p-3.5">
                    {task.image ? (
                      <CachedImage src={task.image} alt={task.productName} onClick={() => setPreviewImage(task.image || null)} className="h-20 w-20 shrink-0 cursor-zoom-in rounded-md border border-slate-200 object-cover dark:border-gray-600" />
                    ) : (
                      <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-md bg-slate-100 text-[10px] font-semibold text-slate-400 dark:bg-gray-700">NO IMAGE</div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <button type="button" onClick={() => onViewOrderDetails(task.recordId)} className="font-mono text-xs font-bold text-blue-600 hover:underline dark:text-blue-400">#{task.orderId}</button>
                        <div className="flex flex-wrap justify-end gap-1">
                          {task.overdueMs > 0 && <span className="rounded-md bg-red-100 px-2 py-0.5 text-[10px] font-black text-red-700 dark:bg-red-900/60 dark:text-red-300">TRỄ DES</span>}
                          <span className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${statusClass}`}>{ORDER_STATUS_LABELS[task.status] || task.status}</span>
                        </div>
                      </div>
                      <h3 className="mt-1.5 line-clamp-2 text-sm font-bold leading-5 text-slate-900 dark:text-white" title={task.productName}>{task.productName}</h3>
                      <p className="mt-1 truncate text-xs text-slate-500 dark:text-gray-400">{task.account} · SL {task.quantity}</p>
                    </div>
                  </div>
                  <div className="flex-1 space-y-1 border-t border-slate-100 px-3.5 py-2.5 text-xs dark:border-gray-700">
                    {task.overdueMs > 0 && (
                      <div className="mb-2 flex items-center justify-between gap-3 border-l-2 border-red-500 bg-red-50 px-2.5 py-1.5 font-bold text-red-700 dark:bg-red-950/40 dark:text-red-300">
                        <span>⚠ Design đang làm trễ</span>
                        <span className="shrink-0">{formatOverdueTime(task.overdueMs)}</span>
                      </div>
                    )}
                    {task.variant && <p className="line-clamp-2 text-slate-500 dark:text-gray-400">{task.variant}</p>}
                    {task.personalization && <p className="line-clamp-2 font-semibold text-amber-700 dark:text-amber-300">{task.personalization}</p>}
                    {task.orderNote && (
                      <div className="border-l-2 border-sky-400 bg-sky-50 px-2.5 py-1.5 text-sky-800 dark:bg-sky-950/30 dark:text-sky-200">
                        <span className="font-bold">Note: </span>
                        <span className="whitespace-pre-line break-words">{task.orderNote}</span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-3 pt-1 text-slate-400">
                      <span>{fmtTime(task.dtLocal, timeZone)}</span>
                      <span className={`rounded-md px-2 py-0.5 font-bold ${task.hasDesignFiles
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'
                        : task.match
                          ? 'bg-sky-50 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300'
                          : 'bg-rose-50 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300'
                      }`}>
                        {task.hasDesignFiles ? 'Đã hoàn thành' : task.match ? 'Đã có folder' : 'Chưa có folder'}
                      </span>
                    </div>
                    {task.designUploader && <p className="truncate pt-1 text-[11px] font-semibold text-cyan-700 dark:text-cyan-300" title={task.designUploader}>Up Design: {task.designUploader}</p>}
                  </div>
                  <div className="flex gap-2 border-t border-slate-100 p-2.5 dark:border-gray-700">
                    <button type="button" onClick={() => onViewOrderDetails(task.recordId)} className="h-9 flex-1 rounded-md border border-slate-200 px-3 text-xs font-bold text-slate-600 hover:bg-slate-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700">Xem đơn</button>
                    <button type="button" onClick={() => task.designType ? openDesign(task) : setPendingTask(task)} className="h-9 flex-1 rounded-md bg-blue-600 px-3 text-xs font-bold text-white hover:bg-blue-700 dark:bg-blue-600 dark:hover:bg-blue-500">{task.designType ? (task.match ? 'Mở Design' : 'Tạo / Link folder') : 'Phân loại Des'}</button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {pendingTask && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4" onClick={() => !assigning && setPendingTask(null)}>
          <div className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-5 shadow-2xl dark:border-gray-700 dark:bg-gray-800" onClick={(event) => event.stopPropagation()}>
            <p className="text-xs font-bold uppercase tracking-widest text-slate-400">Phân loại Design</p>
            <h3 className="mt-2 text-lg font-black text-slate-900 dark:text-white">Ai sẽ làm Design này?</h3>
            <p className="mt-1 line-clamp-2 text-sm text-slate-500 dark:text-gray-400">#{pendingTask.orderId} · {pendingTask.productName}</p>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button type="button" disabled={assigning} onClick={() => void assignDesign(pendingTask, 'TEAM')} className="rounded-md border border-blue-200 bg-blue-50 px-4 py-4 text-sm font-bold text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-900/30 dark:text-blue-300">Team làm</button>
              <button type="button" disabled={assigning} onClick={() => void assignDesign(pendingTask, 'OUTSOURCE')} className="rounded-md border border-amber-200 bg-amber-50 px-4 py-4 text-sm font-bold text-amber-700 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-800 dark:bg-amber-900/30 dark:text-amber-300">Làm ngoài</button>
            </div>
            <button type="button" disabled={assigning} onClick={() => setPendingTask(null)} className="mt-3 w-full rounded-md px-3 py-2 text-sm font-semibold text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:text-gray-400 dark:hover:bg-gray-700">Hủy</button>
          </div>
        </div>
      )}

      {previewImage && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/85 p-4" onClick={() => setPreviewImage(null)}>
          <img src={previewImage} alt="" className="max-h-full max-w-full rounded-md object-contain" />
        </div>
      )}
    </div>
  );
};

export default DesignQueueTab;
