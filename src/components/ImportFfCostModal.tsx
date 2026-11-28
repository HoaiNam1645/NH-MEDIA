import React, { useRef, useState } from 'react';
import { api } from '../services/apiClient';
import Spinner from './Spinner';

interface MatchedRow { orderId: string; cost: number; lines: number; mergedFrom: string[]; oldCost: number | null; recordIds: string[] }
interface UnmatchedRow { orderId: string; cost: number; lines: number }
interface FfCostResult {
  dryRun: boolean;
  total: number;
  matched: MatchedRow[];
  unmatched: UnmatchedRow[];
  matchedCost: number;
  unmatchedCost: number;
}

interface Props {
  onClose: () => void;
  /** recordId → new cost, so the caller can patch loaded records. */
  onImported: (costByRecordId: { [recordId: string]: number }) => void;
}

type Phase = 'select' | 'checking' | 'warning' | 'importing' | 'success' | 'failed';

const money = (n: number | null | undefined) => (n == null ? '-' : `$${Number(n).toFixed(2)}`);
const norm = (v: unknown) => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const ORDER_HEADERS = ['order id', 'orderid', 'order_id', 'mã đơn', 'ma don'];
const COST_HEADERS = ['total cost', 'totalcost', 'total_cost'];

async function parseFile(file: File): Promise<{ orderId: string; cost: number }[]> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  for (const name of wb.SheetNames) {
    const grid: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null });
    for (let h = 0; h < Math.min(grid.length, 20); h++) {
      const header = (grid[h] || []).map(norm);
      const idCol = header.findIndex((c) => ORDER_HEADERS.includes(c));
      const costCol = header.findIndex((c) => COST_HEADERS.includes(c));
      if (idCol < 0 || costCol < 0) continue;
      const rows: { orderId: string; cost: number }[] = [];
      for (const line of grid.slice(h + 1)) {
        const orderId = String(line?.[idCol] ?? '').trim();
        const raw = line?.[costCol];
        const cost = typeof raw === 'number' ? raw : parseFloat(String(raw ?? '').replace(/[$,\s]/g, ''));
        if (orderId && isFinite(cost)) rows.push({ orderId, cost });
      }
      return rows;
    }
  }
  throw new Error('Không tìm thấy cột "Order Id" và "total cost" trong file.');
}

const ImportFfCostModal: React.FC<Props> = ({ onClose, onImported }) => {
  const [phase, setPhase] = useState<Phase>('select');
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<{ orderId: string; cost: number }[]>([]);
  const [preview, setPreview] = useState<FfCostResult | null>(null);
  const [result, setResult] = useState<FfCostResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const busy = phase === 'checking' || phase === 'importing';

  const apply = async (parsed: { orderId: string; cost: number }[]) => {
    setPhase('importing');
    try {
      const res = await api.post<FfCostResult>('/api/import/ff-cost', { rows: parsed });
      setResult(res);
      if (res.matched.length === 0) {
        setError('Không có đơn nào khớp mã đơn trong hệ thống.');
        setPhase('failed');
        return;
      }
      const patch: { [recordId: string]: number } = {};
      res.matched.forEach((m) => m.recordIds.forEach((id) => { patch[id] = m.cost; }));
      onImported(patch);
      setPhase('success');
    } catch (err: any) {
      setError(err?.message || 'Import thất bại.');
      setPhase('failed');
    }
  };

  const handleImport = async () => {
    if (!file) return;
    setError(null);
    setPhase('checking');
    try {
      const parsed = await parseFile(file);
      if (parsed.length === 0) throw new Error('File không có dòng nào có Order Id và total cost.');
      setRows(parsed);
      const res = await api.post<FfCostResult>('/api/import/ff-cost', { rows: parsed, dryRun: true });
      setPreview(res);
      if (res.matched.length === 0) {
        setResult(res);
        setError('Không có đơn nào khớp mã đơn trong hệ thống.');
        setPhase('failed');
        return;
      }
      if (res.unmatched.length > 0) {
        setPhase('warning');
        return;
      }
      await apply(parsed);
    } catch (err: any) {
      setError(err?.message || 'Không đọc được file.');
      setPhase('failed');
    }
  };

  const reset = () => {
    setPhase('select'); setFile(null); setRows([]); setPreview(null); setResult(null); setError(null);
  };

  const unmatchedList = (list: UnmatchedRow[]) => (
    <div className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden">
      <div className="max-h-[40vh] overflow-y-auto">
        <table className="min-w-full text-sm">
          <thead className="bg-gray-50 dark:bg-gray-700 sticky top-0">
            <tr>
              <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 dark:text-gray-300 uppercase">Order Id</th>
              <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-300 uppercase">Số dòng</th>
              <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-300 uppercase">Total cost</th>
            </tr>
          </thead>
          <tbody className="bg-white dark:bg-gray-800 divide-y divide-gray-100 dark:divide-gray-700/60">
            {list.map((u) => (
              <tr key={u.orderId}>
                <td className="px-3 py-2 font-mono text-xs text-gray-900 dark:text-gray-100">{u.orderId}</td>
                <td className="px-3 py-2 text-right text-gray-600 dark:text-gray-400 tabular-nums">{u.lines}</td>
                <td className="px-3 py-2 text-right text-gray-900 dark:text-white tabular-nums">{money(u.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  const btn = 'px-4 py-2 rounded-md font-medium text-sm transition-colors';
  const btnGhost = `${btn} bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-500 text-gray-700 dark:text-white hover:bg-gray-50 dark:hover:bg-gray-600`;
  const btnPrimary = `${btn} bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed`;

  const title = phase === 'warning' ? 'Có đơn không khớp mã đơn'
    : phase === 'success' ? 'Import thành công'
    : phase === 'failed' ? 'Import thất bại'
    : 'Import FF cost';

  return (
    <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-[70] p-4 animate-modal-backdrop" onClick={() => !busy && onClose()}>
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow-2xl w-full max-w-xl max-h-[90vh] flex flex-col border border-gray-200 dark:border-gray-700 animate-modal-scale" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center px-6 py-4 border-b border-gray-200 dark:border-gray-700">
          <h2 className={`text-lg font-bold ${phase === 'warning' ? 'text-amber-600 dark:text-amber-400' : phase === 'success' ? 'text-emerald-600 dark:text-emerald-400' : phase === 'failed' ? 'text-red-600 dark:text-red-400' : 'text-gray-900 dark:text-white'}`}>{title}</h2>
          {!busy && (
            <button onClick={onClose} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors">
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          )}
        </div>

        <div className="p-6 overflow-y-auto space-y-4">
          {phase === 'select' && (
            <>
              <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(e) => { setFile(e.target.files?.[0] || null); e.target.value = ''; }} />
              <div
                onClick={() => inputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); setFile(e.dataTransfer.files?.[0] || null); }}
                className="cursor-pointer rounded-lg border-2 border-dashed border-gray-300 dark:border-gray-600 hover:border-blue-400 hover:bg-gray-50 dark:hover:bg-gray-700/40 p-10 text-center transition-colors"
              >
                {file
                  ? <p className="text-sm font-medium text-gray-900 dark:text-white">{file.name}</p>
                  : <p className="text-sm font-medium text-gray-700 dark:text-gray-200">Chọn hoặc kéo thả file Excel</p>}
              </div>
            </>
          )}

          {busy && (
            <div className="py-12 flex flex-col items-center gap-3">
              <Spinner size="lg" />
              <p className="text-sm text-gray-600 dark:text-gray-300">{phase === 'checking' ? 'Đang kiểm tra mã đơn…' : 'Đang cập nhật FF cost…'}</p>
            </div>
          )}

          {phase === 'warning' && preview && (
            <>
              <p className="text-sm text-gray-700 dark:text-gray-200">
                {preview.unmatched.length}/{preview.total} mã đơn không khớp với đơn nào trong hệ thống ({money(preview.unmatchedCost)}). Các đơn này sẽ bị bỏ qua.
                {' '}{preview.matched.length} đơn khớp ({money(preview.matchedCost)}) sẽ được cập nhật FF cost.
              </p>
              {unmatchedList(preview.unmatched)}
            </>
          )}

          {phase === 'success' && result && (
            <>
              <p className="text-sm text-gray-700 dark:text-gray-200">
                Đã cập nhật FF cost cho {result.matched.length} đơn, tổng {money(result.matchedCost)}.
                {result.matched.filter((m) => m.oldCost != null && m.oldCost !== m.cost).length > 0 && ` Thay thế FF cost cũ của ${result.matched.filter((m) => m.oldCost != null && m.oldCost !== m.cost).length} đơn.`}
                {result.matched.some((m) => m.mergedFrom.length > 0) && ` Gộp ${result.matched.reduce((n, m) => n + m.mergedFrom.length, 0)} mã có hậu tố vào đơn gốc.`}
              </p>
              {result.unmatched.length > 0 && (
                <>
                  <p className="text-sm text-amber-700 dark:text-amber-400">Bỏ qua {result.unmatched.length} mã đơn không khớp ({money(result.unmatchedCost)}):</p>
                  {unmatchedList(result.unmatched)}
                </>
              )}
            </>
          )}

          {phase === 'failed' && (
            <>
              <p className="text-sm text-red-700 dark:text-red-400">{error}</p>
              {result && result.unmatched.length > 0 && unmatchedList(result.unmatched)}
            </>
          )}
        </div>

        <div className="px-6 py-4 border-t border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50 rounded-b-lg flex justify-end gap-3">
          {phase === 'select' && (
            <>
              <button onClick={onClose} className={btnGhost}>Hủy</button>
              <button onClick={handleImport} disabled={!file} className={btnPrimary}>Import</button>
            </>
          )}
          {phase === 'warning' && (
            <>
              <button onClick={onClose} className={btnGhost}>Hủy</button>
              <button onClick={() => void apply(rows)} className={btnPrimary}>Tiếp tục import {preview?.matched.length} đơn</button>
            </>
          )}
          {(phase === 'success' || phase === 'failed') && (
            <>
              <button onClick={reset} className={btnGhost}>Import file khác</button>
              <button onClick={onClose} className={btnPrimary}>Đóng</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default ImportFfCostModal;
