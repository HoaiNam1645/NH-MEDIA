import React, { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';

type PublicFile = {
  url: string;
  name: string;
  format: string | null;
  bytes: number | null;
};

type PublicFilesResponse = {
  folder: string;
  updatedAt: string;
  files: PublicFile[];
};

const imageExtensions = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'svg']);

const extensionOf = (file: PublicFile) =>
  (file.format || /\.([a-z0-9]{1,8})(?:\?|$)/i.exec(file.name || file.url)?.[1] || 'file').toLowerCase();

const formatBytes = (bytes: number | null) => {
  if (!bytes || bytes < 1) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
};

const CopyIcon = ({ className = 'h-4 w-4' }: { className?: string }) => (
  <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M8 8V6a2 2 0 012-2h8a2 2 0 012 2v8a2 2 0 01-2 2h-2M6 8h8a2 2 0 012 2v8a2 2 0 01-2 2H6a2 2 0 01-2-2v-8a2 2 0 012-2z" />
  </svg>
);

const PublicFilesPage: React.FC = () => {
  const location = useLocation();
  const token = location.pathname.split('/').filter(Boolean)[2] || '';
  const [data, setData] = useState<PublicFilesResponse | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/public/files/${encodeURIComponent(token)}`, { cache: 'no-store' })
      .then(async (response) => {
        const body = await response.json().catch(() => null);
        if (!response.ok) throw new Error(body?.message || 'File link is unavailable');
        if (!cancelled) setData(body);
      })
      .catch((reason) => { if (!cancelled) setError(reason?.message || 'File link is unavailable'); });
    return () => { cancelled = true; };
  }, [token]);

  const copy = async (value: string, key: string) => {
    await navigator.clipboard.writeText(value);
    setCopied(key);
    window.setTimeout(() => setCopied((current) => current === key ? '' : current), 1500);
  };

  const allLinks = useMemo(() => data?.files.map((file) => file.url).join('\n') || '', [data]);

  if (error) {
    return (
      <main className="min-h-screen bg-[#f3f1eb] px-5 py-16 text-[#172033]">
        <div className="mx-auto max-w-xl border border-red-200 bg-white p-8 text-center shadow-sm">
          <p className="text-sm font-bold uppercase tracking-[0.2em] text-red-600">Link unavailable</p>
          <h1 className="mt-3 text-2xl font-bold">Không thể mở danh sách file</h1>
          <p className="mt-2 text-sm text-slate-500">{error}</p>
        </div>
      </main>
    );
  }

  if (!data) {
    return <main className="flex min-h-screen items-center justify-center bg-[#f3f1eb] text-sm font-semibold text-slate-500">Loading files...</main>;
  }

  return (
    <main className="min-h-screen bg-[#f3f1eb] text-[#172033]">
      <div className="border-b border-slate-200 bg-[#fffdf8]">
        <div className="mx-auto flex max-w-7xl flex-col gap-5 px-5 py-8 sm:flex-row sm:items-end sm:justify-between sm:px-8">
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-[0.24em] text-blue-600">Feline Design Files</p>
            <h1 className="mt-2 break-words text-2xl font-bold leading-tight sm:text-3xl">{data.folder}</h1>
            <p className="mt-2 text-sm text-slate-500">{data.files.length} files · cập nhật {new Date(data.updatedAt).toLocaleString('vi-VN')}</p>
          </div>
          {data.files.length > 0 && (
            <button type="button" onClick={() => void copy(allLinks, '__all__')} className="inline-flex h-10 flex-shrink-0 items-center justify-center gap-2 border border-blue-200 bg-blue-50 px-4 text-sm font-bold text-blue-700 hover:bg-blue-100">
              <CopyIcon /> {copied === '__all__' ? 'Đã copy tất cả' : 'Copy tất cả link'}
            </button>
          )}
        </div>
      </div>

      <div className="mx-auto max-w-7xl px-5 py-8 sm:px-8">
        {data.files.length === 0 ? (
          <div className="border border-dashed border-slate-300 bg-white px-6 py-16 text-center text-sm text-slate-500">Folder chưa có file.</div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {data.files.map((file, index) => {
              const extension = extensionOf(file);
              const isImage = imageExtensions.has(extension);
              const key = `${index}:${file.url}`;
              return (
                <article key={key} className="overflow-hidden border border-slate-200 bg-white shadow-sm">
                  <a href={file.url} target="_blank" rel="noopener noreferrer" className="flex aspect-[4/3] items-center justify-center bg-[#e9edf2]">
                    {isImage ? (
                      <img src={file.url} alt={file.name} className="h-full w-full object-cover" loading="lazy" />
                    ) : (
                      <div className="px-5 text-center">
                        <span className="inline-flex border border-slate-300 bg-white px-3 py-1 text-xs font-extrabold uppercase tracking-widest text-slate-700">{extension}</span>
                        <p className="mt-4 break-all text-sm font-semibold text-slate-700">{file.name}</p>
                      </div>
                    )}
                  </a>
                  <div className="p-4">
                    <p className="truncate text-sm font-bold" title={file.name}>{file.name}</p>
                    <p className="mt-1 text-xs uppercase tracking-wide text-slate-400">{extension}{file.bytes ? ` · ${formatBytes(file.bytes)}` : ''}</p>
                    <div className="mt-4 grid grid-cols-2 gap-2">
                      <a href={file.url} target="_blank" rel="noopener noreferrer" className="flex h-9 items-center justify-center border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50">Mở file</a>
                      <button type="button" onClick={() => void copy(file.url, key)} className="flex h-9 items-center justify-center gap-1.5 border border-blue-200 bg-blue-50 text-xs font-bold text-blue-700 hover:bg-blue-100">
                        <CopyIcon className="h-3.5 w-3.5" /> {copied === key ? 'Đã copy' : 'Copy link'}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
};

export default PublicFilesPage;
