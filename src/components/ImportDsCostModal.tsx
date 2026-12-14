import React, { useRef, useState } from 'react';
import { api } from '../services/apiClient';
import Spinner from './Spinner';

interface CostRow { orderId: string; cost: number; line: number }
interface InvalidRow { line: number; orderId: string; rawCost: string; reason: string }
interface MatchedRow { orderId: string; cost: number; lines: number; oldCost: number | null; recordIds: string[] }
interface ProblemRow { orderId: string; cost: number; lines: number; reason: string }
interface DsCostResult {
  dryRun: boolean;
  total: number;
  matched: MatchedRow[];
  updated: MatchedRow[];
  unmatched: ProblemRow[];
  failed: ProblemRow[];
  matchedCost: number;
  updatedCost: number;
  unmatchedCost: number;
  overwritten: number;
}

interface Props {
  onClose: () => void;
  onImported: (costByRecordId: Record<string, number>) => void;
}

type Phase = 'select' | 'checking' | 'warning' | 'importing' | 'result' | 'failed';
const money = (value: number | null | undefined) => value == null ? '-' : `$${Number(value).toFixed(2)}`;
const norm = (value: unknown) => String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const ORDER_HEADERS = ['order id', 'orderid', 'order_id', 'order', 'mã đơn', 'ma don'];
const COST_HEADERS = ['cost', 'ds cost', 'dscost', 'ds_cost', 'design cost', 'designcost', 'design_cost'];

async function parseFile(file: File): Promise<{ rows: CostRow[]; invalid: InvalidRow[] }> {
  const XLSX = await import('xlsx');
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  for (const sheetName of workbook.SheetNames) {
    const grid: any[][] = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, raw: true, defval: null });
    for (let headerIndex = 0; headerIndex < Math.min(grid.length, 20); headerIndex++) {
      const header = (grid[headerIndex] || []).map(norm);
      const orderColumn = header.findIndex((cell) => ORDER_HEADERS.includes(cell));
      const costColumn = header.findIndex((cell) => COST_HEADERS.includes(cell));
      if (orderColumn < 0 || costColumn < 0) continue;

      const rows: CostRow[] = [];
      const invalid: InvalidRow[] = [];
      grid.slice(headerIndex + 1).forEach((line, offset) => {
        const lineNumber = headerIndex + offset + 2;
        const orderId = String(line?.[orderColumn] ?? '').trim();
        const rawCost = String(line?.[costColumn] ?? '').trim();
        if (!orderId && !rawCost) return;
        const raw = line?.[costColumn];
        const cost = typeof raw === 'number' ? raw : parseFloat(rawCost.replace(/[$,\s]/g, ''));
        if (!orderId) invalid.push({ line: lineNumber, orderId: '', rawCost, reason: 'Thiếu Order ID' });
        else if (!Number.isFinite(cost)) invalid.push({ line: lineNumber, orderId, rawCost, reason: 'Cost không phải số hợp lệ' });
        else if (cost < 0) invalid.push({ line: lineNumber, orderId, rawCost, reason: 'Cost không được âm' });
        else rows.push({ orderId, cost, line: lineNumber });
      });
      return { rows, invalid };
    }
  }
  throw new Error('Không tìm thấy 2 cột "Order ID" và "Cost" trong file.');
}

const ImportDsCostModal: React.FC<Props> = ({ onClose, onImported }) => {
  const [phase, setPhase] = useState<Phase>('select');
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<CostRow[]>([]);
  const [invalidRows, setInvalidRows] = useState<InvalidRow[]>([]);
  const [preview, setPreview] = useState<DsCostResult | null>(null);
  const [result, setResult] = useState<DsCostResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const busy = phase === 'checking' || phase === 'importing';

  const apply = async (validRows: CostRow[]) => {
    setPhase('importing');
    try {
      const response = await api.post<DsCostResult>('/api/import/ds-cost', { rows: validRows });
      setResult(response);
      const patch: Record<string, number> = {};
      response.updated.forEach((item) => item.recordIds.forEach((recordId) => { patch[recordId] = item.cost; }));
      onImported(patch);
      setPhase('result');
    } catch (err: any) {
      setError(err?.message || 'Import DS cost thất bại.');
      setPhase('failed');
    }
  };

  const handleImport = async () => {
    if (!file) return;
    setError(null);
    setPhase('checking');
    try {
      const parsed = await parseFile(file);
      setInvalidRows(parsed.invalid);
      if (parsed.rows.length === 0) throw new Error('File không có dòng Order ID và Cost hợp lệ.');
      setRows(parsed.rows);
      const response = await api.post<DsCostResult>('/api/import/ds-cost', { rows: parsed.rows, dryRun: true });
      setPreview(response);
      if (response.matched.length === 0) {
        setResult({ ...response, updated: [], failed: [] });
        setError('Không có Order ID nào khớp với đơn trong hệ thống.');
        setPhase('failed');
      } else if (response.unmatched.length > 0 || parsed.invalid.length > 0) {
        setPhase('warning');
      } else {
        await apply(parsed.rows);
      }
    } catch (err: any) {
      setError(err?.message || 'Không đọc được file.');
      setPhase('failed');
    }
  };

  const reset = () => {
    setPhase('select'); setFile(null); setRows([]); setInvalidRows([]); setPreview(null); setResult(null); setError(null);
  };

  const problemTable = (items: Array<ProblemRow | InvalidRow>, type: 'order' | 'line') => (
    <div className="overflow-hidden rounded-md border border-gray-200 dark:border-gray-700">
      <div className="max-h-52 overflow-auto">
        <table className="min-w-full text-sm">
          <thead className="sticky top-0 bg-gray-50 dark:bg-gray-700">
            <tr>
              <th className="px-3 py-2 text-left text-xs font-bold uppercase text-gray-500 dark:text-gray-300">{type === 'line' ? 'Dòng' : 'Order ID'}</th>
              {type === 'line' && <th className="px-3 py-2 text-left text-xs font-bold uppercase text-gray-500 dark:text-gray-300">Order ID</th>}
              <th className="px-3 py-2 text-left text-xs font-bold uppercase text-gray-500 dark:text-gray-300">Lý do</th>
              <th className="px-3 py-2 text-right text-xs font-bold uppercase text-gray-500 dark:text-gray-300">Cost</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 bg-white dark:divide-gray-700 dark:bg-gray-800">
            {items.map((item, index) => {
              const invalid = item as InvalidRow;
              const problem = item as ProblemRow;
              return <tr key={`${type}-${index}`}>
                <td className="px-3 py-2 font-mono text-xs text-gray-900 dark:text-gray-100">{type === 'line' ? invalid.line : problem.orderId}</td>
                {type === 'line' && <td className="px-3 py-2 font-mono text-xs text-gray-900 dark:text-gray-100">{invalid.orderId || '-'}</td>}
                <td className="px-3 py-2 text-xs text-red-600 dark:text-red-400">{item.reason}</td>
                <td className="px-3 py-2 text-right tabular-nums text-gray-700 dark:text-gray-300">{type === 'line' ? invalid.rawCost || '-' : money(problem.cost)}</td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
    </div>
  );

  const displayed = result || preview;
  const btn = 'rounded-md px-4 py-2 text-sm font-medium transition-colors';
  const ghost = `${btn} border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-500 dark:bg-gray-700 dark:text-white dark:hover:bg-gray-600`;
  const primary = `${btn} bg-blue-600 text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50`;
  const title = phase === 'warning' ? 'Kiểm tra dữ liệu DS cost'
    : phase === 'result' ? 'Kết quả import DS cost'
    : phase === 'failed' ? 'Import DS cost thất bại'
    : 'Import DS cost';

  return <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4" onClick={() => !busy && onClose()}>
    <div className="flex max-h-[92vh] w-full max-w-2xl flex-col rounded-lg border border-gray-200 bg-white shadow-2xl dark:border-gray-700 dark:bg-gray-800" onClick={(event) => event.stopPropagation()}>
      <div className="flex items-center justify-between border-b border-gray-200 px-6 py-4 dark:border-gray-700">
        <div><h2 className="text-lg font-bold text-gray-900 dark:text-white">{title}</h2><p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">2 cột: Order ID + Cost. Cost mới sẽ ghi đè DS cost hiện tại.</p></div>
        {!busy && <button onClick={onClose} className="text-gray-400 hover:text-gray-700 dark:hover:text-white"><svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18 18 6M6 6l12 12" /></svg></button>}
      </div>

      <div className="space-y-4 overflow-y-auto p-6">
        {phase === 'select' && <>
          <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(event) => { setFile(event.target.files?.[0] || null); event.target.value = ''; }} />
          <div onClick={() => inputRef.current?.click()} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); setFile(event.dataTransfer.files?.[0] || null); }} className="cursor-pointer rounded-md border-2 border-dashed border-gray-300 p-10 text-center hover:border-blue-400 hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-700/40">
            <p className="font-medium text-gray-800 dark:text-gray-100">{file?.name || 'Chọn hoặc kéo thả file Excel/CSV'}</p>
            <p className="mt-2 text-xs text-gray-500">Header được hỗ trợ: Order ID và Cost / DS Cost / Design Cost</p>
          </div>
        </>}

        {busy && <div className="flex flex-col items-center gap-3 py-12"><Spinner size="lg" /><p className="text-sm text-gray-600 dark:text-gray-300">{phase === 'checking' ? 'Đang đối chiếu Order ID…' : 'Đang ghi đè DS cost…'}</p></div>}

        {(phase === 'warning' || phase === 'result') && displayed && <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/30"><p className="text-xs text-emerald-700">{phase === 'result' ? 'Thành công' : 'Sẽ cập nhật'}</p><p className="mt-1 text-xl font-black text-emerald-800 dark:text-emerald-300">{phase === 'result' ? displayed.updated.length : displayed.matched.length}</p></div>
            <div className="border border-blue-200 bg-blue-50 p-3 dark:border-blue-900 dark:bg-blue-950/30"><p className="text-xs text-blue-700">Ghi đè cost cũ</p><p className="mt-1 text-xl font-black text-blue-800 dark:text-blue-300">{phase === 'result' ? displayed.overwritten : displayed.matched.filter((item) => item.oldCost != null && item.oldCost !== item.cost).length}</p></div>
            <div className="border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30"><p className="text-xs text-amber-700">Không khớp</p><p className="mt-1 text-xl font-black text-amber-800 dark:text-amber-300">{displayed.unmatched.length}</p></div>
            <div className="border border-red-200 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950/30"><p className="text-xs text-red-700">Lỗi / thất bại</p><p className="mt-1 text-xl font-black text-red-800 dark:text-red-300">{invalidRows.length + displayed.failed.length}</p></div>
          </div>
          {phase === 'result' && <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">Đã cập nhật {displayed.updated.length} đơn, tổng DS cost {money(displayed.updatedCost)}.</p>}
          {displayed.unmatched.length > 0 && <section className="space-y-2"><h3 className="text-sm font-bold text-amber-700 dark:text-amber-400">Order ID không khớp ({displayed.unmatched.length})</h3>{problemTable(displayed.unmatched, 'order')}</section>}
          {invalidRows.length > 0 && <section className="space-y-2"><h3 className="text-sm font-bold text-red-700 dark:text-red-400">Dòng dữ liệu không hợp lệ ({invalidRows.length})</h3>{problemTable(invalidRows, 'line')}</section>}
          {displayed.failed.length > 0 && <section className="space-y-2"><h3 className="text-sm font-bold text-red-700 dark:text-red-400">Đơn cập nhật thất bại ({displayed.failed.length})</h3>{problemTable(displayed.failed, 'order')}</section>}
        </>}

        {phase === 'failed' && <><p className="text-sm font-semibold text-red-700 dark:text-red-400">{error}</p>{result?.unmatched.length ? problemTable(result.unmatched, 'order') : null}{invalidRows.length ? problemTable(invalidRows, 'line') : null}</>}
      </div>

      <div className="flex justify-end gap-3 border-t border-gray-200 bg-gray-50 px-6 py-4 dark:border-gray-700 dark:bg-gray-800/50">
        {phase === 'select' && <><button onClick={onClose} className={ghost}>Hủy</button><button onClick={() => void handleImport()} disabled={!file} className={primary}>Kiểm tra & Import</button></>}
        {phase === 'warning' && <><button onClick={onClose} className={ghost}>Hủy</button><button onClick={() => void apply(rows)} className={primary}>Import {preview?.matched.length || 0} đơn khớp</button></>}
        {(phase === 'result' || phase === 'failed') && <><button onClick={reset} className={ghost}>Import file khác</button><button onClick={onClose} className={primary}>Đóng</button></>}
      </div>
    </div>
  </div>;
};

export default ImportDsCostModal;
