import React from 'react';
import type { User, UserProfile } from '../hooks/useAuthLogic';
import { DashboardProvider } from '../contexts/DashboardContext';
import { useUI } from '../contexts/UIContext';

interface ConnectedDashboardProviderProps {
    user: User;
    userProfile: UserProfile;
    logout: () => Promise<void>;
    children: React.ReactNode;
}

const ConnectedDashboardProvider: React.FC<ConnectedDashboardProviderProps> = ({ user, userProfile, logout, children }) => {
    const { activeTab, timeZone, filterDateRange, selectedAccountId, searchTerm } = useUI();
    const processingSearchTerm = activeTab === 'Products' || activeTab === 'Support' || activeTab === 'Fulfill'
        ? searchTerm
        : '';

    return (
        <DashboardProvider
            user={user}
            teamId={userProfile.teamId}
            role={userProfile.role}
            permissions={userProfile.permissions || {}}
            allowedAccounts={userProfile.allowedAccounts || []}
            onLogout={logout}
            activeTab={activeTab}
            timeZone={timeZone}
            filterDateRange={filterDateRange}
            selectedAccountId={selectedAccountId}
            searchTerm={processingSearchTerm}
        >
            {children}
        </DashboardProvider>
    );
};

export default ConnectedDashboardProvider;
