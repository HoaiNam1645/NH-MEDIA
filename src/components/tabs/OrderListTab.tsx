import React, { Suspense, useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, RefreshCw } from 'lucide-react';
import LoadingSpinner from '../LoadingSpinner';
import { ProcessedData, Record } from '../../types';
import DataTable from '../DataTable';
import { ORDER_LIST_INDICES } from '../../constants/dataIndices';
import { formatDateEfficiently } from '../../utils/dateFormatter';
import { ORDER_STATUSES, ORDER_STATUS_LABELS } from '../../constants/orderStatus';
import { useDashboard } from '../../contexts/DashboardContext';
import { createManualOrderRecord, deleteRecord, updateOrderFields } from '../../services/firebaseService';
import EditOrderModal, { EditOrderFields } from '../EditOrderModal';
import ManualOrderModal from '../ManualOrderModal';
import GoogleSheetModal from '../GoogleSheetModal';
import OrderSelectorModal from '../OrderSelectorModal';
import PreviewSyncModal from '../PreviewSyncModal';
import { Product, fetchDesignProducts } from '../../services/productService';
import { api } from '../../services/apiClient';
import { fetchListedIdeas } from '../../services/ideasService';
import { useNotification } from '../../contexts/NotificationContext';
import { DesignType, designRequestsOf, designTypeForItem, designTypesOf, preferredDesignProduct, designFileCountOf } from '../../utils/designItems';
import { captureProductsReturnState, restoreProductsReturnScroll } from '../../utils/productReturnState';
import { useUI } from '../../contexts/UIContext';

const FACTORIES: { key: string; label: string }[] = [
    { key: 'lemiex', label: 'Lemiex' },
    { key: 'mango', label: 'MangoTee' },
    { key: 'vinaway', label: 'Vinaway' },
    { key: 'monkeyking', label: 'MonkeyKing' },
    { key: 'dreamship', label: 'Dreamship' },
    { key: 'hongphat', label: 'HongPhat' },
    { key: 'hogoto', label: 'Hogoto' },
    { key: 'tpemb', label: 'TP EMB' },
    { key: 'printlab', label: 'Printlab' },
];

// Status quick-filter: pipeline statuses + "No tracking" (SHIPPED without a tracking code)
type StatusFilter = 'ALL' | (typeof ORDER_STATUSES)[number] | 'NO_TRACKING';

// Factory filter maps to the ffCode prefix each factory uses
const FF_PREFIX: { [key: string]: string } = {
    lemiex: 'LMX-', mango: 'MGO-', vinaway: 'VNW-', monkeyking: 'MKP-',
    dreamship: 'DSH-', hongphat: 'HPE-', hogoto: 'HGT-', tpemb: 'TPE-', printlab: 'PLB-',
};
const VISIBLE_ORDER_STATUSES = ORDER_STATUSES.filter(status => status !== 'READY');

const normalizeIdeaName = (value?: string | null) => (value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const roundMoney = (value: number): number => Math.round(value * 100) / 100;
const DESIGN_OVERDUE_MS = 2 * 24 * 60 * 60 * 1000;

const formatOverdueTime = (milliseconds: number): string => {
    const hours = Math.max(1, Math.floor(milliseconds / (60 * 60 * 1000)));
    const days = Math.floor(hours / 24);
    const remainingHours = hours % 24;
    if (days === 0) return `${hours} giờ`;
    return remainingHours > 0 ? `${days} ngày ${remainingHours} giờ` : `${days} ngày`;
};

const syncDetailsRevenue = (details: Record['details'] | undefined, amount: number, customerName: string): Record['details'] | undefined => {
    if (!details) return undefined;
    const financials = details.financials;
    const shipping = Number(financials?.shipping || 0);
    const tax = Number(financials?.tax || 0);
    const discount = Number(financials?.discount || 0);
    const itemTotal = roundMoney(Math.max(amount + discount - shipping - tax, 0));
    const currentItems = Array.isArray(details.items) ? details.items : [];
    const nextItems = currentItems.map((item) => {
            if (currentItems.length !== 1) return item;
            const quantity = Math.max(Number(item.quantity || 1), 1);
            return { ...item, price: roundMoney(itemTotal / quantity) };
        });

    return {
        ...details,
        customerName,
        items: nextItems,
        financials: {
            itemTotal,
            discount,
            shipping,
            tax,
            orderTotal: roundMoney(amount),
        },
    };
};
interface OrderListTabProps {
    processedData: ProcessedData;
    dayFilter: string | null;
    sourceFilter: string;
    timeZone: string;
    handleViewOrderDetails: (recordId: string) => void;
    handleResyncOrder: (recordId: string) => Promise<void>;
    handleChangeOrderStatus: (recordId: string, status: string) => Promise<void>;
    handleSaveTracking: (recordId: string, tracking: string) => Promise<void>;
    handleSaveFfNote: (recordId: string, note: string) => Promise<void>;
    allRecords: Record[];
}

const OrderListTab: React.FC<OrderListTabProps> = ({
    processedData,
    dayFilter,
    sourceFilter,
    timeZone,
    handleViewOrderDetails,
    handleResyncOrder,
    handleChangeOrderStatus,
    handleSaveTracking,
    handleSaveFfNote,
    allRecords
}) => {
    const navigate = useNavigate();
    const location = useLocation();
    const [searchParams, setSearchParams] = useSearchParams();
    const { role, setRecords, accounts } = useDashboard();
    const { getTabSearch } = useUI();
    const { addNotification } = useNotification();
    const [showGoogleSheetModal, setShowGoogleSheetModal] = useState(false);
    const [showOrderSelector, setShowOrderSelector] = useState(false);
    const [showPreviewModal, setShowPreviewModal] = useState(false);
    const [showCreateOrder, setShowCreateOrder] = useState(false);
    const [selectedRecords, setSelectedRecords] = useState<Record[]>([]);
    const [fulfillFor, setFulfillFor] = useState<string | null>(null);
    const [mappingSku, setMappingSku] = useState(false);
    const [skuReview, setSkuReview] = useState<{ key: string; recordId: string; itemIndex: number; orderId: string; productName: string; oldSku: string; sku: string }[] | null>(null);
    const [skuReviewSelected, setSkuReviewSelected] = useState<Set<string>>(new Set());
    const [applyingSku, setApplyingSku] = useState(false);
    const [editFor, setEditFor] = useState<string | null>(null);
    const [designProducts, setDesignProducts] = useState<Product[]>([]);
    const [designClock, setDesignClock] = useState(() => Date.now());
    const [showOverdueDetails, setShowOverdueDetails] = useState(false);
    const [pendingDesign, setPendingDesign] = useState<{ productName: string; recordId: string; designItemKey: string; openAfterSave: boolean } | null>(null);
    const recordById = useMemo(() => new Map(allRecords.filter(record => record.id).map(record => [record.id!, record])), [allRecords]);

    const editRecord = editFor ? recordById.get(editFor) || null : null;
    const pendingDesignType = pendingDesign
        ? designTypeForItem(recordById.get(pendingDesign.recordId)?.details, pendingDesign.designItemKey)
        : null;
    const rawOrderStatus = searchParams.get('orderStatus');
    const statusFilter: StatusFilter = rawOrderStatus === 'ALL' || rawOrderStatus === 'NO_TRACKING' || VISIBLE_ORDER_STATUSES.includes(rawOrderStatus as any)
        ? rawOrderStatus as StatusFilter
        : 'ALL';
    const rawFactory = searchParams.get('factory');
    const factoryFilter = rawFactory === 'all' || rawFactory === 'unsent' || !!(rawFactory && FF_PREFIX[rawFactory])
        ? rawFactory
        : 'all';
    const searchParam = searchParams.get('orderQ') || '';
    const [searchInput, setSearchInput] = useState(searchParam);
    const deferredSearch = useDeferredValue(searchInput);
    const skuFilter = searchParams.get('sku') || '';
    const ffCodeFilter = (searchParams.get('ffCode') || '').toLowerCase();

    const updateOrderListParam = useCallback((key: string, value: string | null, replace = false) => {
        setSearchParams(prev => {
            const params = new URLSearchParams(prev);
            if (value === null || value === '') params.delete(key);
            else params.set(key, value);
            return params;
        }, { replace });
    }, [setSearchParams]);

    const setStatusFilter = useCallback((value: StatusFilter) => {
        updateOrderListParam('orderStatus', value);
    }, [updateOrderListParam]);

    const setFactoryFilter = useCallback((value: string) => {
        updateOrderListParam('factory', value);
    }, [updateOrderListParam]);

    useEffect(() => {
        if (searchParam !== searchInput) setSearchInput(searchParam);
        // Only react to browser navigation/external URL changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [searchParam]);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            updateOrderListParam('orderQ', searchInput.trim() ? searchInput : null, true);
        }, 300);
        return () => window.clearTimeout(timer);
    }, [searchInput, updateOrderListParam]);

    const setFfCodeFilter = useCallback((value: string) => {
        updateOrderListParam('ffCode', value || null);
    }, [updateOrderListParam]);

    // Manually-entered FF codes (factory API codes look like "LMX-123" and are excluded).
    const manualFfCodes = useMemo(() => {
        const set = new Set<string>();
        for (const r of allRecords) {
            const code = String(r.ff_code || '').trim();
            if (code && !/^[A-Z]{3}-/.test(code)) set.add(code.toLowerCase());
        }
        if (ffCodeFilter) set.add(ffCodeFilter);
        return [...set].sort();
    }, [allRecords, ffCodeFilter]);

    const setSkuFilter = useCallback((value: string) => {
        updateOrderListParam('sku', value.trim() ? value : null, true);
    }, [updateOrderListParam]);

    useEffect(() => {
        let cancelled = false;
        fetchDesignProducts()
            .then(products => { if (!cancelled) setDesignProducts(products); })
            .catch(() => { if (!cancelled) setDesignProducts([]); });
        return () => { cancelled = true; };
    }, []);

    useEffect(() => {
        const timer = window.setInterval(() => setDesignClock(Date.now()), 60 * 1000);
        return () => window.clearInterval(timer);
    }, []);

    const handleSaveEdit = async (recordId: string, f: EditOrderFields) => {
        const rec = recordById.get(recordId);
        const details = syncDetailsRevenue(rec?.details, f.amount, f.customer_name);
        await updateOrderFields(recordId, {
            order_id: f.order_id,
            amount: f.amount,
            cost_total: f.cost_total,
            design_cost: f.design_cost,
            refund_amount: f.refund_amount,
            ff_code: f.ff_code || null,
            order_status: f.order_status,
            tracking_code: f.tracking_code || null,
            ...(details ? { details } : {}),
        });
        setRecords(prev => prev.map(r => r.id === recordId ? {
            ...r,
            order_id: f.order_id,
            amount: f.amount,
            cost_total: f.cost_total ?? undefined,
            design_cost: f.design_cost ?? undefined,
            refund_amount: f.refund_amount ?? undefined,
            ff_code: f.ff_code || undefined,
            order_status: f.order_status,
            tracking_code: f.tracking_code || undefined,
            ...(details ? { details } : {}),
        } : r));
    };

    const goFulfill = (recordId: string, factory: string) => {
        setFulfillFor(null);
        const qs = new URLSearchParams(getTabSearch('Fulfill'));
        qs.set('section', 'factory');
        qs.set('lmx', recordId);
        if (factory !== 'lemiex') qs.set('fp', factory);
        else qs.delete('fp');
        navigate(`/fulfill?${qs.toString()}`);
    };

    const handleSaveOrderNote = async (recordId: string, note: string) => {
        const rec = recordById.get(recordId);
        const trimmed = note.trim();
        const details = {
            ...((rec?.details || {}) as any),
            orderNote: trimmed,
        };
        await updateOrderFields(recordId, { details });
        setRecords(prev => prev.map(r => r.id === recordId ? { ...r, details: details as any } : r));
    };

    const openDesign = async (productName: string, recordId?: string, designItemKey?: string, designType?: DesignType, navigateAfterSave = true) => {
        const q = productName.trim();
        const params = new URLSearchParams();
        if (q) params.set('design', q);
        if (recordId) {
            params.set('designOrder', recordId);
            if (designItemKey) params.set('designItem', designItemKey);
            try {
                const rec = recordById.get(recordId);
                const previousRequests = designRequestsOf(rec?.details);
                const previousTypes = designTypesOf(rec?.details);
                const previousOrderNote = String((rec?.details as any)?.orderNote || '').trim();
                const outsourceOrderNote = previousOrderNote.toLocaleLowerCase('vi').includes('des làm ngoài')
                    ? previousOrderNote
                    : [previousOrderNote, 'des làm ngoài'].filter(Boolean).join('\n');
                const hasOtherOutsourceItem = Object.entries(previousTypes).some(([key, value]) => key !== designItemKey && value === 'OUTSOURCE');
                const teamOrderNote = hasOtherOutsourceItem
                    ? previousOrderNote
                    : previousOrderNote.split('\n').filter(line => line.trim().toLocaleLowerCase('vi') !== 'des làm ngoài').join('\n').trim();
                const nextOrderNote = designType === 'OUTSOURCE' ? outsourceOrderNote : teamOrderNote;
                const now = new Date().toISOString();
                const details = rec?.details ? {
                    ...rec.details,
                    designRequestedAt: now,
                    ...(designItemKey ? { designRequests: { ...previousRequests, [designItemKey]: now } } : {}),
                    ...(designItemKey && designType ? { designTypes: { ...previousTypes, [designItemKey]: designType } } : {}),
                    ...(designType ? { orderNote: nextOrderNote } : {}),
                } : {
                    designRequestedAt: now,
                    ...(designItemKey ? { designRequests: { [designItemKey]: now } } : {}),
                    ...(designItemKey && designType ? { designTypes: { [designItemKey]: designType } } : {}),
                    ...(designType ? { orderNote: nextOrderNote } : {}),
                };
                await updateOrderFields(recordId, { details });
                setRecords(prev => prev.map(r => r.id === recordId ? { ...r, details: details as any } : r));
            } catch (e) {
                console.error('Failed to assign design order:', e);
            }
        }
        if (!navigateAfterSave) return;
        const returnPath = `${location.pathname}${location.search}${location.hash}`;
        captureProductsReturnState(returnPath);
        const existingFolder = preferredDesignProduct(designProducts, designItemKey);
        if (existingFolder) {
            navigate(`/products/c/${existingFolder.categoryId || 'uncategorized'}/f/${existingFolder.id}${params.toString() ? `?${params.toString()}` : ''}`, { state: { from: returnPath } });
            return;
        }
        navigate(`/products${params.toString() ? `?${params.toString()}` : ''}`, { state: { from: returnPath } });
    };

    const goDesign = (productName: string, recordId?: string, designItemKey?: string, manageType = false) => {
        if (recordId && designItemKey) {
            const rec = recordById.get(recordId);
            const existingType = designTypeForItem(rec?.details, designItemKey);
            if (!existingType || manageType) {
                setPendingDesign({ productName, recordId, designItemKey, openAfterSave: !manageType });
                return;
            }
        }
        void openDesign(productName, recordId, designItemKey);
    };

    // Columns hidden from the Order List UI (data is kept for filtering/export)
    const hiddenIndices = useMemo(() => {
        const hidden = new Set<number>();
        const names = ['Variants', 'Source', 'Currency', 'Image', 'Account', 'DateTime'];
        if (role === 'design') names.push('Revenue', 'FF Cost', 'DS Cost', 'Refund', 'Profit');
        names.forEach(name => {
            const i = processedData.orders.headers.findIndex(h => h === name);
            if (i !== -1) hidden.add(i);
        });
        return hidden;
    }, [processedData.orders.headers, role]);

    const displayHeaders = useMemo(() => {
        return ['Stt', ...processedData.orders.headers.filter((_, i) => !hiddenIndices.has(i))];
    }, [processedData.orders.headers, hiddenIndices]);

    const statusIdx = processedData.orders.headers.indexOf('Status');
    const trackingIdx = processedData.orders.headers.indexOf('Tracking');
    const statusOf = (row: any[]): string => {
        const status = (row[statusIdx] as any)?.value || 'NEW';
        return status === 'READY' ? 'NEW' : status;
    };
    const trackingOf = (row: any[]): string => (row[trackingIdx] as any)?.value || '';

    const ffIdx = processedData.orders.headers.indexOf('FF Code');
    const orderIdIdx = processedData.orders.headers.indexOf('Order ID');
    const productIdx = processedData.orders.headers.indexOf('Product Name');
    const actionsIdx = processedData.orders.headers.indexOf('Actions');
    const accountIdx = processedData.orders.headers.indexOf('Account');
    const dateTimeIdx = processedData.orders.headers.indexOf('DateTime');
    const sourceIdx = processedData.orders.headers.indexOf('Source');
    const skusOf = (row: any[]): string[] => {
        const productCell = row[productIdx] as any;
        const itemSkus = productCell?.type === 'items' && Array.isArray(productCell.items)
            ? productCell.items.map((item: any) => item?.sku ? String(item.sku) : '').filter(Boolean)
            : [];
        const recordId = productCell?.id;
        const rec = recordId ? recordById.get(recordId) : null;
        if (itemSkus.length > 0) return itemSkus;
        return rec?.etsy_fees?.sku ? [String(rec.etsy_fees.sku)] : [];
    };

    const markDesignRows = (rows: any[][]) => {
        if (productIdx === -1) return rows;
        return rows.map(row => {
            const productCell = row[productIdx] as any;
            if (!productCell || productCell.type !== 'items' || !Array.isArray(productCell.items)) return row;
            const record = productCell.id ? recordById.get(productCell.id) : null;
            const nextItems = productCell.items.map((item: any) => {
                const matchedDesign = preferredDesignProduct(designProducts, item.designItemKey);
                const hasDesign = !!matchedDesign;
                const hasDesignFiles = (matchedDesign ? designFileCountOf(matchedDesign) : 0) > 0;
                const designFileCount = matchedDesign ? designFileCountOf(matchedDesign) : 0;
                const designType = designTypeForItem(record?.details, item.designItemKey);
                const createdAt = matchedDesign?.createdAt ? new Date(matchedDesign.createdAt).getTime() : NaN;
                const designOverdueMs = hasDesign && !hasDesignFiles && Number.isFinite(createdAt)
                    ? Math.max(0, designClock - createdAt - DESIGN_OVERDUE_MS)
                    : 0;
                const designOverdue = designOverdueMs > 0;
                return hasDesign === item.hasDesign && hasDesignFiles === item.hasDesignFiles && designFileCount === item.designFileCount && designType === item.designType && designOverdue === item.designOverdue && designOverdueMs === item.designOverdueMs
                    ? item
                    : { ...item, hasDesign, hasDesignFiles, designFileCount, designType, designOverdue, designOverdueMs };
            });
            const hasDesign = nextItems.some((item: any) => item.hasDesign);
            if (productCell.hasDesign === hasDesign && nextItems.every((item: any, i: number) => item === productCell.items[i])) return row;
            const nextRow = [...row];
            nextRow[productIdx] = { ...productCell, items: nextItems, hasDesign };
            return nextRow;
        });
    };

    // Rows after date/source/factory filters — the base both the pills' counts and the table share
    const baseRows = useMemo(() => {
        let rows = processedData.orders.rows;

        if (dayFilter) {
            rows = rows.filter(row => {
                const dtLocal = row[ORDER_LIST_INDICES.DT_LOCAL_RAW] as string;
                return formatDateEfficiently(dtLocal, timeZone) === dayFilter;
            });
        }

        if (sourceFilter !== 'All') {
            rows = rows.filter(row => {
                const source = row[ORDER_LIST_INDICES.SOURCE] as string;
                return source === sourceFilter;
            });
        }

        if (factoryFilter === 'unsent') {
            rows = rows.filter(row => !/^[A-Z]{3}-/.test(String(row[ffIdx] || '')));
        } else if (factoryFilter !== 'all' && FF_PREFIX[factoryFilter]) {
            rows = rows.filter(row => String(row[ffIdx] || '').startsWith(FF_PREFIX[factoryFilter]));
        }

        if (ffCodeFilter) {
            rows = rows.filter(row => String(row[ffIdx] || '').trim().toLowerCase() === ffCodeFilter);
        }

        const q = deferredSearch.trim().toLowerCase();
        if (q) {
            rows = rows.filter(row => {
                const oid = String(row[orderIdIdx] || '').toLowerCase();
                const pname = String((row[productIdx] as any)?.name || '').toLowerCase();
                const trk = trackingOf(row).toLowerCase();
                return oid.includes(q) || pname.includes(q) || trk.includes(q);
            });
        }

        const skuQ = skuFilter.trim().slice(0, 2).toLowerCase();
        if (skuQ) {
            rows = rows.filter(row => skusOf(row).some(sku => sku.trim().slice(0, 2).toLowerCase() === skuQ));
        }

        return rows;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [processedData.orders.rows, dayFilter, sourceFilter, timeZone, factoryFilter, ffCodeFilter, ffIdx, deferredSearch, skuFilter, recordById]);

    const statusCounts = useMemo(() => {
        const counts: { [key: string]: number } = { ALL: baseRows.length, NO_TRACKING: 0 };
        for (const row of baseRows) {
            const s = statusOf(row);
            counts[s] = (counts[s] || 0) + 1;
            if (s === 'SHIPPED' && !trackingOf(row)) counts.NO_TRACKING += 1;
        }
        return counts;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [baseRows]);

    const visibleRows = useMemo(() => {
        let rows = markDesignRows(baseRows);

        if (statusFilter === 'NO_TRACKING') {
            rows = rows.filter(row => statusOf(row) === 'SHIPPED' && !trackingOf(row));
        } else if (statusFilter !== 'ALL') {
            rows = rows.filter(row => statusOf(row) === statusFilter);
        }

        return rows;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [baseRows, statusFilter, designProducts, recordById, designClock]);

    const overdueDesignItems = useMemo(() => markDesignRows(processedData.orders.rows).flatMap(row => {
        if (['SHIPPED', 'CANCELLED', 'REFUND'].includes(statusOf(row))) return [];
        const productCell = productIdx !== -1 ? row[productIdx] as any : null;
        if (!productCell || !Array.isArray(productCell.items)) return [];
        const orderId = orderIdIdx !== -1 ? String(row[orderIdIdx] || 'N/A') : 'N/A';
        return productCell.items
            .filter((item: any) => item.designOverdue)
            .map((item: any) => ({ recordId: productCell.id as string | undefined, orderId, productName: item.name || 'Sản phẩm', overdueMs: Number(item.designOverdueMs || 0) }));
        // Keep the warning global even when the table is filtered by day, source, status or search.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [processedData.orders.rows, designProducts, recordById, designClock, productIdx, orderIdIdx, statusIdx]);

    const displayRows = useMemo(() => {
        let rows = visibleRows.map(row => {
            const next = [...row];
            const productCell = productIdx !== -1 ? row[productIdx] as any : null;
            const designItems = Array.isArray(productCell?.items) ? productCell.items : [];
            if (actionsIdx !== -1 && designItems.length > 0) {
                const actionCell = row[actionsIdx] as any;
                const actions = Array.isArray(actionCell?.actions)
                    ? actionCell.actions.filter((action: any) => action.type !== 'design')
                    : [];
                const designActions = designItems.map((item: any, index: number) => {
                    const typeLabel = item.designType === 'TEAM' ? 'Team' : item.designType === 'OUTSOURCE' ? 'Ngoài' : 'Chọn';
                    return {
                        type: 'design',
                        label: designItems.length > 1 ? `Des ${index + 1}: ${typeLabel}` : (item.designType ? `Des: ${typeLabel}` : 'Phân loại Des'),
                        productName: item.designProductName || item.name || '',
                        recordId: item.designRecordId || productCell?.id,
                        designItemKey: item.designItemKey,
                    };
                });
                next[actionsIdx] = {
                    ...actionCell,
                    type: 'action_group',
                    actions: [...actions, ...designActions],
                };
            }
            if (orderIdIdx !== -1) {
                next[orderIdIdx] = {
                    type: 'order_meta',
                    id: productCell?.id,
                    orderId: row[orderIdIdx],
                    account: accountIdx !== -1 ? row[accountIdx] : '',
                    dateTime: dateTimeIdx !== -1 ? row[dateTimeIdx] : '',
                    source: sourceIdx !== -1 ? row[sourceIdx] : '',
                } as any;
            }
            return next;
        });

        if (hiddenIndices.size > 0) {
            rows = rows.map(row => row.filter((_, i) => !hiddenIndices.has(i)));
        }

        return rows.map((row, index) => [index + 1, ...row]);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [visibleRows, hiddenIndices, actionsIdx]);

    useEffect(() => {
        const path = `${location.pathname}${location.search}${location.hash}`;
        restoreProductsReturnScroll(path);
    }, [displayRows.length, location.pathname, location.search, location.hash]);

    const filteredRecords = useMemo(() => {
        const ids = new Set<string>();
        visibleRows.forEach(row => {
            const productCell = row[productIdx] as any;
            if (productCell?.id) ids.add(productCell.id);
        });
        return allRecords.filter(record => record.id && ids.has(record.id));
    }, [visibleRows, productIdx, allRecords]);

    const statusPills: { key: StatusFilter; label: string }[] = [
        { key: 'ALL', label: 'All' },
        ...VISIBLE_ORDER_STATUSES.map(s => ({ key: s as StatusFilter, label: ORDER_STATUS_LABELS[s] || s })),
        { key: 'NO_TRACKING', label: 'No tracking' },
    ];

    const handleOrderSelection = (selectedIds: Set<string>) => {
        const records = allRecords.filter(r => r.id && selectedIds.has(r.id));
        setSelectedRecords(records);
        setShowOrderSelector(false);
        setShowPreviewModal(true);
    };

    const handleMapSkuFromIdeas = async () => {
        if (mappingSku) return;
        setMappingSku(true);
        try {
            const ideas = await fetchListedIdeas();
            const skuByName = new Map<string, string>();
            ideas.forEach(idea => {
                const key = normalizeIdeaName(idea.productName);
                if (key && idea.sku && !skuByName.has(key)) skuByName.set(key, idea.sku);
            });

            const candidates: NonNullable<typeof skuReview> = [];
            for (const row of baseRows) {
                const productCell = row[productIdx] as any;
                if (!productCell || productCell.type !== 'items' || !Array.isArray(productCell.items)) continue;
                const recordId = productCell.id;
                if (!recordId) continue;
                const orderId = String(recordById.get(recordId)?.order_id || (orderIdIdx !== -1 ? row[orderIdIdx] : '') || '');
                productCell.items.forEach((item: any, itemIndex: number) => {
                    const matchedSku = skuByName.get(normalizeIdeaName(item?.name));
                    if (!matchedSku) return;
                    const oldSku = String(item?.sku || '').trim();
                    if (oldSku === matchedSku) return;
                    candidates.push({ key: `${recordId}:${itemIndex}`, recordId, itemIndex, orderId, productName: item?.name || '', oldSku, sku: matchedSku });
                });
            }

            const missing = candidates.filter(c => !c.oldSku);
            const conflicts = candidates.filter(c => c.oldSku);
            if (missing.length > 0) {
                await writeSkuUpdates(missing);
                addNotification(`Đã map SKU cho ${missing.length} item từ Ideas.`, 'success');
            }
            if (conflicts.length > 0) {
                setSkuReview(conflicts);
                setSkuReviewSelected(new Set(conflicts.map(c => c.key)));
            } else if (missing.length === 0) {
                addNotification('Không có đơn trống SKU hoặc sai SKU nào trùng tên với Ideas.', 'info');
            }
        } catch (error) {
            console.error('Map SKU from ideas failed:', error);
            addNotification('Map SKU từ Ideas thất bại, thử lại giúp mình.', 'error');
        } finally {
            setMappingSku(false);
        }
    };

    const writeSkuUpdates = async (chosen: { recordId: string; itemIndex: number; sku: string }[]) => {
        const updatesBySku = new Map<string, { recordId: string; itemIndex: number }[]>();
        chosen.forEach(c => {
            const list = updatesBySku.get(c.sku) || [];
            list.push({ recordId: c.recordId, itemIndex: c.itemIndex });
            updatesBySku.set(c.sku, list);
        });
        for (const [sku, items] of updatesBySku.entries()) {
            await api.patch('/api/records', { sku, items });
        }
        setRecords(prev => prev.map(record => {
            if (!record.id || !record.details?.items) return record;
            const ownUpdates = chosen.filter(u => u.recordId === record.id);
            if (ownUpdates.length === 0) return record;
            const items = record.details.items.map((item, index) => {
                const update = ownUpdates.find(u => u.itemIndex === index);
                return update ? { ...item, sku: update.sku } : item;
            });
            return {
                ...record,
                details: { ...record.details, items },
                etsy_fees: items.length === 1 ? { ...(record.etsy_fees || {}), sku: items[0].sku || null } : record.etsy_fees,
            };
        }));
    };

    const applySkuReview = async () => {
        if (!skuReview || applyingSku) return;
        const chosen = skuReview.filter(c => skuReviewSelected.has(c.key));
        if (chosen.length === 0) return;
        setApplyingSku(true);
        try {
            await writeSkuUpdates(chosen);
            addNotification(`Đã ghi đè SKU cho ${chosen.length} item theo Ideas.`, 'success');
            setSkuReview(null);
        } catch (error) {
            console.error('Apply SKU from ideas failed:', error);
            addNotification('Cập nhật SKU thất bại, thử lại giúp mình.', 'error');
        } finally {
            setApplyingSku(false);
        }
    };

    const handleCreateManualOrder = async (record: Partial<Record>) => {
        const saved = await createManualOrderRecord(record);
        setRecords(prev => prev.some(r => r.id === saved.id) ? prev : [saved, ...prev]);
        addNotification(`Đã tạo đơn #${saved.order_id || saved.id}.`, 'success');
    };

    const handleDeleteOrder = async (recordId: string) => {
        const rec = recordById.get(recordId);
        const label = rec?.order_id ? `#${rec.order_id}` : 'đơn này';
        if (!window.confirm(`Xoá ${label} khỏi hệ thống? Đơn sẽ không còn hiển thị và không tính vào thống kê.`)) return;
        try {
            await deleteRecord('', recordId);
            setRecords(prev => prev.filter(r => r.id !== recordId));
            addNotification(`Đã xoá ${label}.`, 'success');
        } catch (error) {
            console.error('Delete order failed:', error);
            addNotification('Xoá đơn thất bại, thử lại giúp mình.', 'error');
        }
    };

    return (
        <div className="h-full bg-gray-50 dark:bg-gray-900 overflow-y-auto [&::-webkit-scrollbar]:hidden [-ms-overflow-style:'none'] [scrollbar-width:'none'] relative">
            <div className="p-2 md:p-6">
                <div className="mb-3 space-y-3">
                    <div className="flex gap-2 overflow-x-auto pb-1 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:'none'] [scrollbar-width:'none']">
                        {statusPills.map(p => (
                            <button
                                key={p.key}
                                onClick={() => setStatusFilter(p.key)}
                                className={`flex-none px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                                    statusFilter === p.key
                                        ? 'bg-blue-600 text-white'
                                        : 'bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'
                                }`}
                            >
                                {p.label} ({statusCounts[p.key] || 0})
                            </button>
                        ))}
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-start">
                        <select
                            value={factoryFilter}
                            onChange={e => setFactoryFilter(e.target.value)}
                            className="h-9 w-full sm:w-44 px-3 rounded-full text-xs font-medium bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                            <option value="all">All factories</option>
                            <option value="unsent">Not fulfilled</option>
                            {FACTORIES.map(f => (
                                <option key={f.key} value={f.key}>{f.label}</option>
                            ))}
                        </select>
                        <select
                            value={ffCodeFilter}
                            onChange={e => setFfCodeFilter(e.target.value)}
                            className="h-9 w-full sm:w-36 px-3 rounded-full text-xs font-medium bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                            <option value="">All FF codes</option>
                            {manualFfCodes.map(code => (
                                <option key={code} value={code}>{code}</option>
                            ))}
                        </select>
                        <input
                            value={searchInput}
                            onChange={e => setSearchInput(e.target.value)}
                            placeholder="Order ID, product, tracking"
                            className="h-9 w-full sm:w-72 px-3 rounded-full text-xs bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        <input
                            value={skuFilter}
                            onChange={e => setSkuFilter(e.target.value)}
                            placeholder="SKU prefix"
                            className="h-9 w-full sm:w-36 px-3 rounded-full text-xs bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        <button
                            type="button"
                            onClick={() => setShowCreateOrder(true)}
                            disabled={accounts.length === 0}
                            className="h-9 w-full sm:w-auto px-3 rounded-full text-xs font-semibold bg-blue-50 dark:bg-blue-900/25 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40 disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
                            title="Tạo đơn hàng thủ công"
                        >
                            <Plus className="w-4 h-4" />
                            <span>Create Order</span>
                        </button>
                        {role !== 'fulfillment' && role !== 'design' && (
                            <>
                                <button
                                    type="button"
                                    onClick={handleMapSkuFromIdeas}
                                    disabled={mappingSku}
                                    className="h-9 w-full sm:w-auto px-3 rounded-full text-xs font-semibold bg-pink-50 dark:bg-pink-900/25 border border-pink-200 dark:border-pink-800 text-pink-700 dark:text-pink-300 hover:bg-pink-100 dark:hover:bg-pink-900/40 disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
                                    title="Map SKU từ Ideas theo tên sản phẩm"
                                >
                                    <RefreshCw className={`w-4 h-4 ${mappingSku ? 'animate-spin' : ''}`} />
                                    <span>{mappingSku ? 'Mapping' : 'Map SKU từ Ideas'}</span>
                                </button>
                            </>
                        )}
                    </div>
                </div>
                {overdueDesignItems.length > 0 && (
                    <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
                        <div className="flex items-start gap-3">
                            <span className="mt-0.5 text-lg" aria-hidden="true">⚠</span>
                            <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div>
                                        <p className="text-sm font-bold">{overdueDesignItems.length} Design đang làm trễ</p>
                                        <p className="mt-0.5 text-xs text-red-700 dark:text-red-400">Folder đã được tạo hơn 2 ngày nhưng vẫn chưa có file Design.</p>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => setShowOverdueDetails(value => !value)}
                                        className="shrink-0 rounded-md border border-red-300 bg-white/70 px-2.5 py-1 text-xs font-bold text-red-700 hover:bg-red-100 dark:border-red-800 dark:bg-red-950/50 dark:text-red-300 dark:hover:bg-red-900/50"
                                    >
                                        {showOverdueDetails ? 'Thu gọn' : `Xem chi tiết (${overdueDesignItems.length})`}
                                    </button>
                                </div>
                                {!showOverdueDetails && (
                                    <p className="mt-1 truncate text-xs font-medium">
                                        {overdueDesignItems.slice(0, 5).map(item => `#${item.orderId} (${formatOverdueTime(item.overdueMs)})`).join(' · ')}
                                        {overdueDesignItems.length > 5 ? ` · +${overdueDesignItems.length - 5} mục khác` : ''}
                                    </p>
                                )}
                                {showOverdueDetails && (
                                    <div className="mt-3 max-h-64 space-y-1.5 overflow-y-auto pr-1">
                                        {overdueDesignItems.map((item, index) => (
                                            <div key={`${item.recordId || item.orderId}-${index}`} className="flex items-center gap-3 rounded-md border border-red-200/80 bg-white/70 px-3 py-2 text-xs dark:border-red-900/70 dark:bg-red-950/40">
                                                <button
                                                    type="button"
                                                    onClick={() => item.recordId && handleViewOrderDetails(item.recordId)}
                                                    disabled={!item.recordId}
                                                    className="w-28 shrink-0 text-left font-bold text-red-700 hover:underline disabled:no-underline dark:text-red-300"
                                                >
                                                    #{item.orderId}
                                                </button>
                                                <span className="min-w-0 flex-1 truncate text-red-800 dark:text-red-200" title={item.productName}>{item.productName}</span>
                                                <span className="shrink-0 rounded bg-red-100 px-2 py-0.5 font-bold text-red-700 dark:bg-red-900/60 dark:text-red-300">Trễ {formatOverdueTime(item.overdueMs)}</span>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                )}
                <div style={{ height: overdueDesignItems.length > 0 ? (showOverdueDetails ? 'max(240px, calc(100vh - 560px))' : 'calc(100vh - 300px)') : 'calc(100vh - 205px)' }}>
                    <Suspense fallback={<LoadingSpinner variant="card" count={5} />}>
                        <DataTable
                            headers={displayHeaders}
                            data={displayRows}
                            onViewOrderDetails={handleViewOrderDetails}
                            onResyncOrder={handleResyncOrder}
                            onChangeOrderStatus={handleChangeOrderStatus}
                            onSaveTracking={handleSaveTracking}
                            onSaveOrderNote={handleSaveOrderNote}
                            onSaveFfNote={handleSaveFfNote}
                            onEditOrder={setEditFor}
                            onFulfillOrder={setFulfillFor}
                            onDesignOrder={goDesign}
                            onDeleteOrder={handleDeleteOrder}
                            mobileRowHeight={340}
                            autoHeight={false}
                            scrollParentId="orders-list"
                        />
                    </Suspense>
                </div>
            </div>

            {/* Floating Action Button - Select Orders to Sync */}
            {role !== 'fulfillment' && role !== 'design' && (
            <div className="fixed bottom-28 left-4 md:bottom-8 md:left-auto md:right-8 z-40">
                <button
                    onClick={() => setShowOrderSelector(true)}
                    className="bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-600 hover:to-emerald-700 text-white rounded-full p-4 shadow-lg hover:shadow-xl transition-all duration-200 flex items-center gap-2 group"
                    title="Select Orders to Sync"
                >
                    <svg className="w-6 h-6" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M19 3H5C3.9 3 3 3.9 3 5V19C3 20.1 3.9 21 5 21H19C20.1 21 21 20.1 21 19V5C21 3.9 20.1 3 19 3M19 19H5V5H19V19M12 13H7V11H12V13M17 9H7V7H17V9M17 17H7V15H17V17Z" />
                    </svg>
                    <span className="hidden md:group-hover:inline-block font-medium text-sm whitespace-nowrap">
                        Select Orders
                    </span>
                </button>
            </div>
            )}

            {/* Order Selector Modal */}
            <OrderSelectorModal
                isOpen={showOrderSelector}
                onClose={() => setShowOrderSelector(false)}
                allRecords={filteredRecords}
                onConfirm={handleOrderSelection}
                onOpenSettings={() => setShowGoogleSheetModal(true)}
            />

            {/* Google Sheet Config Modal - NO records */}
            {showGoogleSheetModal && (
                <GoogleSheetModal
                    isOpen={showGoogleSheetModal}
                    onClose={() => setShowGoogleSheetModal(false)}
                    records={[]}
                />
            )}

            {/* Preview Sync Modal */}
            <PreviewSyncModal
                isOpen={showPreviewModal}
                onClose={() => {
                    setShowPreviewModal(false);
                    setSelectedRecords([]);
                }}
                selectedRecords={selectedRecords}
                onSuccess={() => {
                    setShowPreviewModal(false);
                    setSelectedRecords([]);
                }}
            />

            <ManualOrderModal
                isOpen={showCreateOrder}
                accounts={accounts}
                onClose={() => setShowCreateOrder(false)}
                onCreate={handleCreateManualOrder}
            />

            {editRecord && (
                <EditOrderModal
                    record={editRecord}
                    onClose={() => setEditFor(null)}
                    onSave={handleSaveEdit}
                />
            )}

            {pendingDesign && (
                <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4" onClick={() => setPendingDesign(null)}>
                    <div className="w-full max-w-sm rounded-xl border border-gray-200 bg-white p-5 shadow-2xl dark:border-gray-700 dark:bg-gray-800" onClick={e => e.stopPropagation()}>
                        <h3 className="text-base font-bold text-gray-900 dark:text-white">{pendingDesignType ? 'Cập nhật loại Design' : 'Phân loại Design'}</h3>
                        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                            {pendingDesignType ? `Hiện tại: ${pendingDesignType === 'TEAM' ? 'Team làm' : 'Làm ngoài'}. Chọn loại mới cho item này.` : 'Chọn người thực hiện Design cho item này.'}
                        </p>
                        <div className="mt-4 grid grid-cols-2 gap-3">
                            <button
                                type="button"
                                onClick={() => {
                                    const selection = pendingDesign;
                                    setPendingDesign(null);
                                    void openDesign(selection.productName, selection.recordId, selection.designItemKey, 'TEAM', selection.openAfterSave);
                                }}
                                className={`rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-900/30 dark:text-blue-300 ${pendingDesignType === 'TEAM' ? 'ring-2 ring-blue-500' : ''}`}
                            >
                                Team làm
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    const selection = pendingDesign;
                                    setPendingDesign(null);
                                    void openDesign(selection.productName, selection.recordId, selection.designItemKey, 'OUTSOURCE', selection.openAfterSave);
                                }}
                                className={`rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-700 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-900/30 dark:text-amber-300 ${pendingDesignType === 'OUTSOURCE' ? 'ring-2 ring-amber-500' : ''}`}
                            >
                                Làm ngoài
                            </button>
                        </div>
                        <button
                            type="button"
                            onClick={() => setPendingDesign(null)}
                            className="mt-4 w-full rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700"
                        >
                            Hủy
                        </button>
                    </div>
                </div>
            )}

            {skuReview && (() => {
                const allChecked = skuReview.every(c => skuReviewSelected.has(c.key));
                const toggle = (key: string) => setSkuReviewSelected(prev => {
                    const next = new Set(prev);
                    if (next.has(key)) next.delete(key); else next.add(key);
                    return next;
                });
                return (
                <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-[70] p-4" onClick={() => !applyingSku && setSkuReview(null)}>
                    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-2xl w-full max-w-4xl max-h-[85vh] flex flex-col border border-gray-200 dark:border-gray-700" onClick={e => e.stopPropagation()}>
                        <div className="px-5 py-4 border-b border-gray-200 dark:border-gray-700">
                            <h3 className="text-base font-bold text-gray-900 dark:text-white">Đơn có SKU khác Ideas</h3>
                            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{skuReview.length} item trùng tên sản phẩm nhưng SKU khác Ideas</p>
                        </div>
                        <div className="overflow-auto flex-1">
                            <table className="w-full text-sm">
                                <thead className="sticky top-0 bg-gray-50 dark:bg-gray-700 text-xs uppercase text-gray-500 dark:text-gray-300">
                                    <tr>
                                        <th className="px-4 py-2 w-8"><input type="checkbox" checked={allChecked} onChange={() => setSkuReviewSelected(allChecked ? new Set() : new Set(skuReview.map(c => c.key)))} /></th>
                                        <th className="px-2 py-2 text-left">Order ID</th>
                                        <th className="px-2 py-2 text-left">Product</th>
                                        <th className="px-2 py-2 text-left whitespace-nowrap">SKU hiện tại</th>
                                        <th className="px-2 py-2 text-left whitespace-nowrap">SKU Ideas</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                                    {skuReview.map(c => (
                                        <tr key={c.key} className="hover:bg-gray-50 dark:hover:bg-gray-700/50 cursor-pointer" onClick={() => toggle(c.key)}>
                                            <td className="px-4 py-2"><input type="checkbox" checked={skuReviewSelected.has(c.key)} onChange={() => toggle(c.key)} onClick={e => e.stopPropagation()} /></td>
                                            <td className="px-2 py-2 whitespace-nowrap text-gray-900 dark:text-white">{c.orderId}</td>
                                            <td className="px-2 py-2 text-gray-700 dark:text-gray-300"><div className="line-clamp-2">{c.productName}</div></td>
                                            <td className="px-2 py-2 whitespace-nowrap"><span className="text-red-600 dark:text-red-400 line-through">{c.oldSku}</span></td>
                                            <td className="px-2 py-2 whitespace-nowrap font-semibold text-emerald-700 dark:text-emerald-400">{c.sku}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <div className="px-5 py-3 border-t border-gray-200 dark:border-gray-700 flex items-center justify-between gap-3">
                            <span className="text-xs text-gray-500 dark:text-gray-400">Đã chọn {skuReviewSelected.size}/{skuReview.length}</span>
                            <div className="flex gap-2">
                                <button disabled={applyingSku} onClick={() => setSkuReview(null)} className="px-4 py-2 text-sm font-medium bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-500 text-gray-700 dark:text-white rounded-md hover:bg-gray-50 dark:hover:bg-gray-600">Huỷ</button>
                                <button disabled={applyingSku || skuReviewSelected.size === 0} onClick={applySkuReview} className="px-4 py-2 text-sm font-medium bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:opacity-50">{applyingSku ? 'Đang cập nhật...' : 'Xác nhận ghi đè'}</button>
                            </div>
                        </div>
                    </div>
                </div>
                );
            })()}
            {/* Factory picker for the Fulfill action */}
            {fulfillFor && (() => {
                // Pre-mark the factory this order was already sent to (from its ffCode prefix)
                const prefixToKey: { [p: string]: string } = {
                    LMX: 'lemiex', MGO: 'mango', VNW: 'vinaway', MKP: 'monkeyking',
                    DSH: 'dreamship', HPE: 'hongphat', HGT: 'hogoto', TPE: 'tpemb', PLB: 'printlab',
                };
                const ffCode = recordById.get(fulfillFor)?.ff_code || '';
                const m = /^([A-Z]{3})-/.exec(ffCode);
                const sentKey = m ? prefixToKey[m[1]] || null : null;
                return (
                <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-[70] p-4" onClick={() => setFulfillFor(null)}>
                    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-2xl w-full max-w-xs border border-gray-200 dark:border-gray-700 p-5" onClick={e => e.stopPropagation()}>
                        <h3 className="text-base font-bold text-gray-900 dark:text-white mb-3">Send to factory</h3>
                        <div className="space-y-2">
                            {FACTORIES.map(f => (
                                <button
                                    key={f.key}
                                    onClick={() => goFulfill(fulfillFor, f.key)}
                                    className={`w-full px-4 py-2.5 text-sm font-medium text-left rounded-md transition-colors flex items-center justify-between gap-2 ${
                                        f.key === sentKey
                                            ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 border border-blue-300 dark:border-blue-700'
                                            : 'bg-gray-50 dark:bg-gray-700 text-gray-900 dark:text-white hover:bg-blue-50 dark:hover:bg-blue-900/30 hover:text-blue-700 dark:hover:text-blue-300'
                                    }`}
                                >
                                    <span>{f.label}</span>
                                    {f.key === sentKey && (
                                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300 whitespace-nowrap">
                                            Sent • {ffCode}
                                        </span>
                                    )}
                                </button>
                            ))}
                        </div>
                        <div className="flex justify-end mt-4">
                            <button onClick={() => setFulfillFor(null)} className="px-4 py-2 text-sm font-medium bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-500 text-gray-700 dark:text-white rounded-md hover:bg-gray-50 dark:hover:bg-gray-600">
                                Cancel
                            </button>
                        </div>
                    </div>
                </div>
                );
            })()}
        </div>
    );
};

export default OrderListTab;
