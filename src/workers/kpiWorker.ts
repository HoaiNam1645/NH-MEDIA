import { computeKpi, ComputeKpiOptions } from '../utils/kpiProcessing';

interface KpiWorkerMessage extends ComputeKpiOptions {
  requestId: number;
}

self.onmessage = (event: MessageEvent<KpiWorkerMessage>) => {
  const { requestId, ...options } = event.data;
  try {
    self.postMessage({ requestId, success: true, data: computeKpi(options) });
  } catch (error: any) {
    self.postMessage({ requestId, success: false, error: error?.message || 'KPI processing failed' });
  }
};

