import React, { Suspense, lazy } from 'react';
import { useDashboard } from '../../contexts/DashboardContext';
import KpiCard from '../KpiCard';
import { KpiValue } from '../../types';
import ChartErrorBoundary from '../ChartErrorBoundary';
import LoadingSpinner from '../LoadingSpinner';
import { ProcessedData } from '../../types';
import DataTable from '../DataTable';

import OverviewChart from '../OverviewChart';
import SummaryChart from '../SummaryChart';
import SellerRanking from '../SellerRanking';
import FundsDetailModal from '../FundsDetailModal';
import { useUI } from '../../contexts/UIContext';

interface OverviewTabProps {
    processedData: ProcessedData;
    isSingleDay: boolean;
    handleViewDayDetails: (date: string) => void;
}

const OverviewTab: React.FC<OverviewTabProps> = ({ processedData, isSingleDay, handleViewDayDetails }) => {
    const { role, permissions, records, accounts } = useDashboard();
    const { timeZone, filterDateRange } = useUI();
    const [fundsSeller, setFundsSeller] = React.useState<string | null>(null);
    const isOwner = role === 'owner';
    const canViewFunds = isOwner || permissions.viewFunds;
    const canViewCost = isOwner || (permissions.viewCost ?? permissions.viewFulfill);
    const hiddenValue: KpiValue = { value: '---', direction: 'neutral' };

    // Memoize KPI values to prevent recalculation
    const kpiValues = React.useMemo(() => ({
        orders: processedData.summary.kpis['Total Orders'] || { value: '---' },
        profit: canViewCost ? (processedData.summary.kpis['Profit'] || { value: '---' }) : hiddenValue,
        revenue: processedData.summary.kpis['Revenue'] || { value: '---' },
        funds: canViewFunds ? (processedData.summary.kpis['Funds'] || { value: '---' }) : hiddenValue,
        cost: canViewCost ? (processedData.summary.kpis['Cost'] || { value: '---' }) : hiddenValue
    }), [processedData.summary.kpis, canViewFunds, canViewCost, hiddenValue]);

    return (
        <div className="p-2 md:p-6">
            {/* 1. KPIs Section (Merged from Summary) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 md:gap-6 mb-6">
                <KpiCard title="Total Orders" value={kpiValues.orders} />
                <KpiCard title="Profit" value={kpiValues.profit} />
                <KpiCard title="Revenue" value={kpiValues.revenue} />
                <KpiCard title="Funds" value={kpiValues.funds} onClick={canViewFunds ? () => setFundsSeller('') : undefined} />
                <KpiCard title="Cost" value={kpiValues.cost} />
            </div>

            {/* 2. Charts Section */}
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 mb-6">
                {/* Main Overview Chart - Takes 1/2 width */}
                <ChartErrorBoundary>
                    <OverviewChart data={processedData.overview.chartData} />
                </ChartErrorBoundary>

                {/* Revenue Chart - Takes 1/2 width */}
                <ChartErrorBoundary>
                    <SummaryChart
                        data={processedData.summary.chartData}
                        hideTitle={true}
                        hideFunds={!canViewFunds}
                    />
                </ChartErrorBoundary>
            </div>

            {/* 3. Detailed Tables */}
            <div className="space-y-6">
                {/* Seller Ranking (all shop metrics + total items) */}
                <SellerRanking sellers={processedData.summary.sellerRanking || []} onFundsClick={canViewFunds ? seller => setFundsSeller(seller || '') : undefined} />

                {/* Daily Breakdown (Card View) - Hide if single day */}
                {!isSingleDay && (
                    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-100 dark:border-gray-700 overflow-hidden">
                        <div className="p-4 border-b border-gray-200 dark:border-gray-700">
                            <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Daily Breakdown</h3>
                        </div>
                        <div className="">
                            <Suspense fallback={<LoadingSpinner variant="card" count={5} />}>
                                <DataTable
                                    headers={processedData.overview.table.headers}
                                    data={processedData.overview.table.rows}
                                    onViewDayDetails={handleViewDayDetails}
                                    autoHeight={true}
                                    mobileRowHeight={260} // Increased to show all rows including Cost without scroll
                                    forceCardView={true}
                                />
                            </Suspense>
                        </div>
                    </div>
                )}
            </div>

            {fundsSeller !== null && (
                <FundsDetailModal
                    records={records}
                    accounts={accounts}
                    timeZone={timeZone}
                    dateRange={filterDateRange}
                    initialSeller={fundsSeller || undefined}
                    onClose={() => setFundsSeller(null)}
                />
            )}
        </div>
    );
};

export default OverviewTab;
