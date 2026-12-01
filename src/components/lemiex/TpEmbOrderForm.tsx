// TP EMB (seller.customzily.com) create-order form. Items are identified by
// product_type + variant1 (size) + variant2 (color) ids from their catalog;
// selects fall back to plain id inputs when the catalog is unavailable.
import React, { useCallback, useEffect, useState } from 'react';
import { useDashboard } from '../../contexts/DashboardContext';
import { Record } from '../../types';
import FulfillOrderHeader from './FulfillOrderHeader';
import DesignPickerModal from '../DesignPickerModal';
import DesignUrlField from './DesignUrlField';
import Spinner from '../Spinner';
import { TpEmbOption, TpEmbProduct, getTpEmbProducts, createFactoryOrder } from '../../services/factoryService';

const inputCls = 'w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-md text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500';
const labelCls = 'block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1';
const cardCls = 'bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700';
const sectionTitleCls = 'text-[11px] font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider';

const SUPPLIER_ID = 1440;

interface DesignRow {
  position: string;
  design: string;
  design_dst: string;
  design_pdf: string;
  glitterColors: string;
  yarnColors: string;
  fabricPatterns: string;
}

interface ItemState {
  productName: string;
  quantity: number;
  productType: string;
  variant1: string;
  variant2: string;
  mockup: string;
  note: string;
  designs: DesignRow[];
}

const emptyDesign = (position = ''): DesignRow => ({
  position, design: '', design_dst: '', design_pdf: '', glitterColors: '', yarnColors: '', fabricPatterns: '',
});

// Their API expects the full country name.
const countryName = (value?: string): string => {
  const v = (value || 'US').trim();
  if (!/^[A-Za-z]{2}$/.test(v)) return v;
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(v.toUpperCase()) || v;
  } catch {
    return v;
  }
};

// Some products (cap, blanket) only have one variant.
const hasVariant2 = (p?: TpEmbProduct) => !p || p.variant1.length === 0 || p.variant2.length > 0;

const isUrl = (v: string) => /^https?:\/\//i.test(v.trim());
const isId = (v: string) => /^[1-9]\d*$/.test(v.trim());

const IdField: React.FC<{
  label: string;
  value: string;
  options: TpEmbOption[];
  onChange: (v: string) => void;
  className?: string;
}> = ({ label, value, options, onChange, className }) => (
  <div className={className}>
    <label className={labelCls}>{options.length > 0 ? label : `${label} ID`}</label>
    {options.length > 0 ? (
      <select value={value} onChange={e => onChange(e.target.value)} className={inputCls}>
        <option value="">Select</option>
        {options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
    ) : (
      <input inputMode="numeric" value={value} onChange={e => onChange(e.target.value)} className={inputCls} />
    )}
  </div>
);

const TpEmbOrderForm: React.FC<{ record: Record; onBack: () => void }> = ({ record, onBack }) => {
  const { setRecords } = useDashboard();
  const addr = record.details?.shippingAddress;

  const [products, setProducts] = useState<TpEmbProduct[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  useEffect(() => {
    getTpEmbProducts()
      .then(setProducts)
      .catch((e: any) => setCatalogError(e?.message || 'Cannot reach TP EMB'));
  }, []);

  const [items, setItems] = useState<ItemState[]>(() =>
    (record.details?.items || []).map(i => ({
      productName: i.name || '',
      quantity: Number((i as any).quantity) || 1,
      productType: '',
      variant1: '',
      variant2: '',
      mockup: i.image || '',
      note: '',
      designs: [emptyDesign('front')],
    }))
  );

  const patchItem = useCallback((idx: number, patch: Partial<ItemState>) => {
    setItems(prev => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  }, []);

  const patchDesign = useCallback((idx: number, di: number, patch: Partial<DesignRow>) => {
    setItems(prev => prev.map((it, i) => (i === idx
      ? { ...it, designs: it.designs.map((d, j) => (j === di ? { ...d, ...patch } : d)) }
      : it)));
  }, []);

  const [shipping, setShipping] = useState({
    name: addr?.name || record.details?.customerName || '',
    line1: addr?.address1 || '',
    line2: addr?.address2 || '',
    city: addr?.city || '',
    state: addr?.state || '',
    zip: addr?.zip || '',
    country: countryName(addr?.country),
    phone: '',
  });
  const [buyerEmail, setBuyerEmail] = useState(record.details?.customerEmail || '');
  const [noteFromBuyer, setNoteFromBuyer] = useState('');
  const [iossNumber, setIossNumber] = useState('');

  const [pickTarget, setPickTarget] = useState<{ apply: (url: string) => void } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<{ order_id: string } | null>(null);

  const handleSubmit = async () => {
    setSubmitError(null);
    if (!record.order_id) return setSubmitError('This record has no order id');
    if (items.length === 0) return setSubmitError('This order has no items');
    for (const [i, it] of items.entries()) {
      if (!isId(it.productType)) return setSubmitError(`Item ${i + 1}: product is required`);
      const product = products.find(p => p.id === it.productType);
      if (!isId(it.variant1)) return setSubmitError(`Item ${i + 1}: ${product?.variant1Label || 'Variant 1'} is required`);
      if (hasVariant2(product) && !isId(it.variant2)) return setSubmitError(`Item ${i + 1}: ${product?.variant2Label || 'Variant 2'} is required`);
      if (!isUrl(it.mockup)) return setSubmitError(`Item ${i + 1}: mockup URL is required`);
      for (const d of it.designs) {
        if (!d.position.trim()) return setSubmitError(`Item ${i + 1}: position is required`);
        if (!isUrl(d.design)) return setSubmitError(`Item ${i + 1}: design URL is required`);
        if (d.design_dst.trim() && !isUrl(d.design_dst)) return setSubmitError(`Item ${i + 1}: DST must be a URL`);
        if (d.design_pdf.trim() && !isUrl(d.design_pdf)) return setSubmitError(`Item ${i + 1}: PDF must be a URL`);
      }
    }
    for (const k of ['name', 'line1', 'city', 'state', 'zip', 'country'] as const) {
      if (!shipping[k].trim()) return setSubmitError(`Address: ${k} is required`);
    }

    const payload = {
      shippingAddress: {
        name: shipping.name.trim(),
        line1: shipping.line1.trim(),
        line2: shipping.line2.trim(),
        city: shipping.city.trim(),
        state: shipping.state.trim(),
        zip: shipping.zip.trim(),
        country: shipping.country.trim(),
        phone: shipping.phone.trim(),
        force_verified_delivery: false,
      },
      external_id: String(record.order_id),
      supplier_id: SUPPLIER_ID,
      orderItems: items.map(it => ({
        designs: it.designs.map(d => ({
          position: d.position.trim(),
          design: d.design.trim(),
          design_dst: d.design_dst.trim(),
          design_pdf: d.design_pdf.trim(),
          glitterColors: d.glitterColors.trim(),
          yarnColors: d.yarnColors.trim(),
          fabricPatterns: d.fabricPatterns.trim(),
        })),
        quantity: it.quantity,
        mockup: it.mockup.trim(),
        product_type: Number(it.productType),
        variant1: Number(it.variant1),
        ...(it.variant2 ? { variant2: Number(it.variant2) } : {}),
        note: it.note.trim(),
      })),
      noteFromBuyer: noteFromBuyer.trim(),
      buyerEmail: buyerEmail.trim(),
      ioss_number: iossNumber.trim(),
    };

    setSubmitting(true);
    try {
      const resp = await createFactoryOrder('tpemb', record.id!, payload);
      setResult({ order_id: resp.order_id });
      setRecords(prev => prev.map(r => r.id === record.id
        ? { ...r, ff_code: resp.ff_code, order_status: resp.order_status || r.order_status, cost_total: resp.cost_total ?? r.cost_total }
        : r));
    } catch (e: any) {
      setSubmitError(e?.message || 'Create order failed');
    } finally {
      setSubmitting(false);
    }
  };

  if (result) {
    return (
      <div className={`${cardCls} p-6 max-w-lg`}>
        <p className="text-base font-semibold text-gray-900 dark:text-white mb-1">Order created on TP EMB</p>
        <p className="text-sm text-gray-600 dark:text-gray-300 mb-4">
          TP EMB order: <span className="font-mono">TPE-{result.order_id}</span> — record #{record.order_id} set to Producing.
        </p>
        <button onClick={onBack} className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-md font-semibold text-sm">
          Back to orders
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <FulfillOrderHeader record={record} onBack={onBack} />

      {catalogError && <div className={`${cardCls} p-4 text-sm text-red-600 dark:text-red-400`}>{catalogError}</div>}

      {items.map((it, idx) => {
        const product = products.find(p => p.id === it.productType);
        return (
          <div key={idx} className={`${cardCls} p-4`}>
            <div className="flex items-center gap-3 pb-3 border-b border-gray-100 dark:border-gray-700/60">
              <p className="flex-grow min-w-0 text-sm font-semibold text-gray-900 dark:text-white truncate" title={it.productName}>
                {idx + 1}. {it.productName}
              </p>
              <div className="flex items-center gap-2 flex-shrink-0">
                <span className={sectionTitleCls}>Qty</span>
                <input
                  type="number" min={1} value={it.quantity}
                  onChange={e => patchItem(idx, { quantity: Math.max(1, parseInt(e.target.value, 10) || 1) })}
                  className={`${inputCls} w-16 text-center`}
                />
              </div>
            </div>

            <div className="py-3 border-b border-gray-100 dark:border-gray-700/60">
              <p className={`${sectionTitleCls} mb-2`}>Variant</p>
              <div className="grid grid-cols-2 md:grid-cols-12 gap-2 items-end">
                <IdField className="md:col-span-6" label="Product" value={it.productType} options={products}
                  onChange={v => {
                    const valid = products.find(p => p.id === v)?.positions || [];
                    patchItem(idx, {
                      productType: v, variant1: '', variant2: '',
                      designs: it.designs.map(d => (valid.length === 0 || valid.some(p => p.id === d.position) ? d : { ...d, position: '' })),
                    });
                  }} />
                <IdField className="md:col-span-3" label={product?.variant1Label || 'Variant 1'} value={it.variant1} options={product?.variant1 || []}
                  onChange={v => patchItem(idx, { variant1: v })} />
                {hasVariant2(product) && (
                  <IdField className="md:col-span-3" label={product?.variant2Label || 'Variant 2'} value={it.variant2} options={product?.variant2 || []}
                    onChange={v => patchItem(idx, { variant2: v })} />
                )}
                <DesignUrlField className="col-span-2 md:col-span-6" label="Mockup URL" value={it.mockup}
                  onChange={v => patchItem(idx, { mockup: v })}
                  onPick={() => setPickTarget({ apply: url => patchItem(idx, { mockup: url }) })} />
                <div className="col-span-2 md:col-span-6">
                  <label className={labelCls}>Note</label>
                  <input value={it.note} onChange={e => patchItem(idx, { note: e.target.value })} className={inputCls} />
                </div>
              </div>
            </div>

            <div className="pt-3">
              <div className="flex items-center justify-between mb-2">
                <p className={sectionTitleCls}>Design</p>
                <button
                  onClick={() => patchItem(idx, { designs: [...it.designs, emptyDesign()] })}
                  className="px-2.5 py-1 text-xs font-semibold bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded hover:bg-gray-200 dark:hover:bg-gray-600"
                >
                  Add position
                </button>
              </div>
              <div className="space-y-2">
                {it.designs.map((d, di) => (
                  <div key={di} className="grid grid-cols-2 md:grid-cols-12 gap-2 items-end bg-gray-50 dark:bg-gray-700/40 rounded-md p-2">
                    <div className="col-span-2 md:col-span-2">
                      <label className={labelCls}>Position</label>
                      {product && product.positions.length > 0 ? (
                        <select value={d.position} onChange={e => patchDesign(idx, di, { position: e.target.value })} className={inputCls}>
                          <option value="">Select</option>
                          {product.positions.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                        </select>
                      ) : (
                        <input value={d.position} onChange={e => patchDesign(idx, di, { position: e.target.value })} className={inputCls} />
                      )}
                    </div>
                    <DesignUrlField className="col-span-2 md:col-span-4" label="Design URL" value={d.design}
                      onChange={v => patchDesign(idx, di, { design: v })}
                      onPick={() => setPickTarget({ apply: url => patchDesign(idx, di, { design: url }) })} />
                    <DesignUrlField className="col-span-2 md:col-span-3" label="DST URL" value={d.design_dst}
                      onChange={v => patchDesign(idx, di, { design_dst: v })}
                      onPick={() => setPickTarget({ apply: url => patchDesign(idx, di, { design_dst: url }) })} />
                    <DesignUrlField className="col-span-2 md:col-span-3" label="PDF URL" value={d.design_pdf}
                      onChange={v => patchDesign(idx, di, { design_pdf: v })}
                      onPick={() => setPickTarget({ apply: url => patchDesign(idx, di, { design_pdf: url }) })} />
                    {([['glitterColors', 'Glitter colors'], ['yarnColors', 'Yarn colors'], ['fabricPatterns', 'Fabric patterns']] as [keyof DesignRow, string][]).map(([k, label]) => (
                      <div key={k} className="md:col-span-3">
                        <label className={labelCls}>{label}</label>
                        <input value={d[k]} onChange={e => patchDesign(idx, di, { [k]: e.target.value })} className={inputCls} />
                      </div>
                    ))}
                    {it.designs.length > 1 && (
                      <button
                        onClick={() => patchItem(idx, { designs: it.designs.filter((_, j) => j !== di) })}
                        className="md:col-span-3 px-2 py-2 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 rounded"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })}

      <div className={`${cardCls} p-4`}>
        <p className={`${sectionTitleCls} mb-3`}>Customer address</p>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {([
            ['name', 'Name'], ['phone', 'Phone'], ['line1', 'Street 1'], ['line2', 'Street 2'],
            ['city', 'City'], ['state', 'State'], ['zip', 'Zip'], ['country', 'Country'],
          ] as [keyof typeof shipping, string][]).map(([k, label]) => (
            <div key={k}>
              <label className={labelCls}>{label}</label>
              <input value={shipping[k]} onChange={e => setShipping(prev => ({ ...prev, [k]: e.target.value }))} className={inputCls} />
            </div>
          ))}
          <div>
            <label className={labelCls}>Email</label>
            <input value={buyerEmail} onChange={e => setBuyerEmail(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>Buyer note</label>
            <input value={noteFromBuyer} onChange={e => setNoteFromBuyer(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>IOSS number</label>
            <input value={iossNumber} onChange={e => setIossNumber(e.target.value)} className={inputCls} />
          </div>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button
          onClick={handleSubmit}
          disabled={submitting}
          className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-md font-semibold text-sm disabled:opacity-50 flex items-center gap-2"
        >
          {submitting && <Spinner size="sm" color="text-white" />}
          {submitting ? 'Sending…' : 'Create TP EMB order'}
        </button>
        {submitError && <p className="text-sm text-red-600 dark:text-red-400">{submitError}</p>}
      </div>

      {pickTarget && (
        <DesignPickerModal onPick={url => pickTarget.apply(url)} onClose={() => setPickTarget(null)} />
      )}
    </div>
  );
};

export default TpEmbOrderForm;
