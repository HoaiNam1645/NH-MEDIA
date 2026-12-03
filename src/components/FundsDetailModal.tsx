import React, { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Search, Wallet, X } from 'lucide-react';
import { Account, Record } from '../types';

interface FundsDetailModalProps {
  records: Record[];
  accounts: Account[];
  timeZone: string;
  dateRange: { from: string; to: string };
  initialSeller?: string;
  onClose: () => void;
}

const amountDisplay = (value: number, currency: string) => `${value.toLocaleString('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})} ${currency}`;

const dateKey = (value: string, timeZone: string) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(value));
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
};

const FundsDetailModal: React.FC<FundsDetailModalProps> = ({
  records,
  accounts,
  timeZone,
  dateRange,
  initialSeller,
  onClose,
}) => {
  const labelByEmail = useMemo(() => new Map(accounts.map(account => [account.email, account.label || account.email])), [accounts]);
  const initialAccount = useMemo(() => {
    if (!initialSeller) return 'all';
    return accounts.find(account => account.email === initialSeller || (account.label || account.email) === initialSeller)?.email || 'all';
  }, [accounts, initialSeller]);

  const [accountFilter, setAccountFilter] = useState(initialAccount);
  const [currencyFilter, setCurrencyFilter] = useState('all');
  const [query, setQuery] = useState('');

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const baseFunds = useMemo(() => {
    const visibleEmails = new Set(accounts.map(account => account.email));
    return records
      .filter(record => record.kind === 'Funds' && record.amount > 0 && visibleEmails.has(record.account))
      .sort((a, b) => new Date(b.dt_local).getTime() - new Date(a.dt_local).getTime());
  }, [records, accounts]);

  const currencies = useMemo(() => [...new Set(baseFunds.map(record => record.currency || 'USD'))].sort(), [baseFunds]);
  const fundAccounts = useMemo(() => {
    const emails = new Set(baseFunds.map(record => record.account));
    return accounts.filter(account => emails.has(account.email)).sort((a, b) => (a.label || a.email).localeCompare(b.label || b.email));
  }, [accounts, baseFunds]);

  const visibleFunds = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return baseFunds.filter(record => {
      const currency = record.currency || 'USD';
      if (accountFilter !== 'all' && record.account !== accountFilter) return false;
      if (currencyFilter !== 'all' && currency !== currencyFilter) return false;
      if (!normalizedQuery) return true;
      const label = labelByEmail.get(record.account) || record.account;
      return [label, record.account, record.source, record.email_id, record.amount, currency]
        .some(value => String(value || '').toLowerCase().includes(normalizedQuery));
    });
  }, [baseFunds, accountFilter, currencyFilter, query, labelByEmail]);

  const totals = useMemo(() => {
    const values = new Map<string, number>();
    visibleFunds.forEach(record => {
      const currency = record.currency || 'USD';
      values.set(currency, (values.get(currency) || 0) + record.amount);
    });
    return [...values.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [visibleFunds]);

  const groups = useMemo(() => {
    const grouped = new Map<string, Record[]>();
    visibleFunds.forEach(record => {
      const key = dateKey(record.dt_local, timeZone);
      grouped.set(key, [...(grouped.get(key) || []), record]);
    });
    return [...grouped.entries()].sort(([a], [b]) => b.localeCompare(a));
  }, [visibleFunds, timeZone]);

  const rangeLabel = dateRange.from === dateRange.to ? dateRange.from : `${dateRange.from} → ${dateRange.to}`;

  return (
    <div className="fixed inset-0 z-[90] bg-slate-950/45 p-2 sm:p-5" onMouseDown={onClose}>
      <section className="mx-auto flex h-full max-h-[94vh] w-full max-w-7xl flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-2xl dark:border-gray-700 dark:bg-gray-800" onMouseDown={event => event.stopPropagation()}>
        <header className="flex items-start justify-between gap-4 border-b border-slate-200 px-4 py-4 dark:border-gray-700 sm:px-6">
          <div className="flex min-w-0 items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
              <Wallet className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">Funds detail</h2>
              <p className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500 dark:text-gray-400">
                <CalendarDays className="h-3.5 w-3.5" /> {rangeLabel} · {timeZone}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-md p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-gray-700 dark:hover:text-white" aria-label="Close Funds detail">
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="border-b border-slate-200 bg-slate-50/70 px-4 py-3 dark:border-gray-700 dark:bg-gray-900/30 sm:px-6">
          <div className="grid gap-2 md:grid-cols-[minmax(220px,1fr)_220px_150px]">
            <label className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Tìm shop, email, số tiền..." className="h-10 w-full rounded-md border border-slate-300 bg-white pl-9 pr-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 dark:border-gray-600 dark:bg-gray-800 dark:text-white dark:focus:ring-blue-900/40" />
            </label>
            <select value={accountFilter} onChange={event => setAccountFilter(event.target.value)} className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-700 outline-none focus:border-blue-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200">
              <option value="all">All shops</option>
              {fundAccounts.map(account => <option key={account.id} value={account.email}>{account.label || account.email}</option>)}
            </select>
            <select value={currencyFilter} onChange={event => setCurrencyFilter(event.target.value)} className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-700 outline-none focus:border-blue-500 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200">
              <option value="all">All currencies</option>
              {currencies.map(currency => <option key={currency} value={currency}>{currency}</option>)}
            </select>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            <span className="text-slate-500 dark:text-gray-400"><strong className="text-slate-900 dark:text-white">{visibleFunds.length}</strong> transactions</span>
            <span className="text-slate-500 dark:text-gray-400"><strong className="text-slate-900 dark:text-white">{groups.length}</strong> payout days</span>
            {totals.map(([currency, value]) => (
              <span key={currency} className="font-bold tabular-nums text-emerald-700 dark:text-emerald-300">{amountDisplay(value, currency)}</span>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto">
          {groups.length === 0 ? (
            <div className="flex h-full min-h-72 items-center justify-center px-6 text-center text-sm text-slate-500 dark:text-gray-400">Không có khoản Funds phù hợp với bộ lọc.</div>
          ) : (
            <table className="min-w-[900px] w-full border-collapse">
              <thead className="sticky top-0 z-10 bg-white shadow-[0_1px_0_0_#e2e8f0] dark:bg-gray-800 dark:shadow-[0_1px_0_0_#374151]">
                <tr>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-gray-400">Time</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-gray-400">Shop</th>
                  <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-gray-400">Amount</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-gray-400">Source</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-gray-400">Email reference</th>
                </tr>
              </thead>
              <tbody>
                {groups.map(([day, dayRecords]) => {
                  const dayTotals = new Map<string, number>();
                  dayRecords.forEach(record => {
                    const currency = record.currency || 'USD';
                    dayTotals.set(currency, (dayTotals.get(currency) || 0) + record.amount);
                  });
                  const dayTitle = new Intl.DateTimeFormat('vi-VN', { timeZone: 'UTC', weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(`${day}T00:00:00Z`));
                  return (
                    <React.Fragment key={day}>
                      <tr className="border-y border-slate-200 bg-slate-100/80 dark:border-gray-700 dark:bg-gray-900/60">
                        <td colSpan={5} className="px-4 py-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-sm font-bold capitalize text-slate-800 dark:text-gray-100">{dayTitle}</span>
                            <span className="text-xs text-slate-500 dark:text-gray-400">{dayRecords.length} khoản · {[...dayTotals.entries()].map(([currency, value]) => amountDisplay(value, currency)).join(' + ')}</span>
                          </div>
                        </td>
                      </tr>
                      {dayRecords.map(record => (
                        <tr key={record.id || record.email_id || `${record.account}-${record.dt_local}-${record.amount}`} className="border-b border-slate-100 hover:bg-sky-50/50 dark:border-gray-700/60 dark:hover:bg-gray-700/30">
                          <td className="px-4 py-3 text-sm tabular-nums text-slate-600 dark:text-gray-300">{new Intl.DateTimeFormat('vi-VN', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(record.dt_local))}</td>
                          <td className="px-4 py-3">
                            <p className="text-sm font-semibold text-slate-900 dark:text-white">{labelByEmail.get(record.account) || record.account}</p>
                            <p className="mt-0.5 text-xs text-slate-400">{record.account}</p>
                          </td>
                          <td className="px-4 py-3 text-right text-sm font-bold tabular-nums text-emerald-700 dark:text-emerald-300">{amountDisplay(record.amount, record.currency || 'USD')}</td>
                          <td className="px-4 py-3 text-sm text-slate-600 dark:text-gray-300">{record.source === 'Funds_On_The_Way' ? 'Funds on the way' : record.source || '--'}</td>
                          <td className="max-w-[260px] truncate px-4 py-3 font-mono text-xs text-slate-400" title={record.email_id || ''}>{record.email_id || '--'}</td>
                        </tr>
                      ))}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
};

export default FundsDetailModal;
