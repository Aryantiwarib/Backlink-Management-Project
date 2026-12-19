import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './config/queryClient';
import { ToastProvider } from './context/ToastContext';
import { AuthProvider } from './context/AuthContext';
import { WebsiteProvider } from './context/WebsiteContext';
import { DashboardProvider } from './context/DashboardContext';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { AdminRoute } from './components/auth/AdminRoute';
import { MainLayout } from './layouts/MainLayout';
import { DashboardPage } from './pages/DashboardPage';
import { WebsiteManagementPage } from './pages/WebsiteManagementPage';
import { BacklinkExplorerPage } from './pages/BacklinkExplorerPage';
import { BacklinkMonitoringPage } from './pages/BacklinkMonitoringPage';
import { LinkProspectingPage } from './pages/LinkProspectingPage';
import { CampaignManagementPage } from './pages/CampaignManagementPage';
import { CampaignDetailsPage } from './pages/CampaignDetailsPage';
import { OutreachEmailPage } from './pages/OutreachEmailPage';
import { SeoToolsPage } from './pages/SeoToolsPage';
import { AiAssistantPage } from './pages/AiAssistantPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { SubscriptionPage } from './pages/SubscriptionPage';
import { AdminDiscountTokensPage } from './pages/AdminDiscountTokensPage';
import { AdminImageCreditsPage } from './pages/AdminImageCreditsPage';
import { KeywordResearchPage } from './pages/KeywordResearchPage';
import { ContentPlannerPage } from './pages/ContentPlannerPage';
import { ContentStudioDashboardPage } from './pages/ContentStudioDashboardPage';
import { ContentCalendarPage } from './pages/ContentCalendarPage';
import { CreateArticlePage } from './pages/CreateArticlePage';
import { ArticleEditorPage } from './pages/ArticleEditorPage';
import { ArticlePreviewPage } from './pages/ArticlePreviewPage';
import { WordPressIntegrationsPage } from './pages/WordPressIntegrationsPage';
import { CustomApiIntegrationsPage } from './pages/CustomApiIntegrationsPage';
import { ComingSoonPage } from './pages/ComingSoonPage';
import { LoginPage } from './pages/LoginPage';
import { SignupPage } from './pages/SignupPage';
import { PrivacyPolicyPage } from './pages/PrivacyPolicyPage';

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary>
        <ToastProvider>
          <AuthProvider>
            <WebsiteProvider>
              <DashboardProvider>
                <BrowserRouter>
                <Routes>
                  {/* Public Auth & Legal Routes */}
                  <Route path="/login" element={<LoginPage />} />
                  <Route path="/signup" element={<SignupPage />} />
                  <Route path="/privacy-policy" element={<PrivacyPolicyPage />} />

                  {/* Protected Workspace Routes */}
                  <Route element={<ProtectedRoute />}>
                    <Route path="/" element={<MainLayout />}>
                      <Route index element={<DashboardPage />} />
                      <Route path="websites" element={<WebsiteManagementPage />} />
                      <Route path="backlinks" element={<BacklinkExplorerPage />} />
                      <Route path="link-acquisition" element={<LinkProspectingPage />} />
                      <Route path="prospecting" element={<LinkProspectingPage />} />
                      <Route path="campaigns" element={<CampaignManagementPage />} />
                      <Route path="campaigns/:campaignId" element={<CampaignDetailsPage />} />
                      <Route path="outreach" element={<OutreachEmailPage />} />
                      <Route path="email-outreach" element={<OutreachEmailPage />} />
                      <Route path="marketplace" element={<ComingSoonPage />} />
                      <Route path="keyword-research" element={<KeywordResearchPage />} />
                      <Route path="keywords" element={<KeywordResearchPage />} />
                      <Route path="content-planner" element={<ContentPlannerPage />} />
                      <Route path="topic-clusters" element={<ContentPlannerPage />} />
                      <Route path="content-studio" element={<ContentStudioDashboardPage />} />
                      <Route path="content-studio/calendar" element={<ContentCalendarPage />} />
                      <Route path="content-studio/create" element={<CreateArticlePage />} />
                      <Route path="content-studio/:articleId/edit" element={<ArticleEditorPage />} />
                      <Route path="content-studio/:articleId/preview" element={<ArticlePreviewPage />} />
                      <Route path="backlink-audit" element={<BacklinkMonitoringPage />} />
                      <Route path="monitoring" element={<BacklinkMonitoringPage />} />
                      <Route path="seo-tools" element={<SeoToolsPage />} />
                      <Route path="assistant" element={<AiAssistantPage />} />
                      <Route path="ai-assistant" element={<AiAssistantPage />} />
                      <Route path="analytics" element={<AnalyticsPage />} />
                      <Route path="reports" element={<AnalyticsPage />} />
                      <Route path="subscription" element={<SubscriptionPage />} />
                      <Route path="billing" element={<Navigate to="/subscription" replace />} />
                      <Route element={<AdminRoute />}>
                        <Route path="admin/discount-tokens" element={<AdminDiscountTokensPage />} />
                        <Route path="admin/image-credits" element={<AdminImageCreditsPage />} />
                      </Route>
                      <Route path="integrations/wordpress" element={<WordPressIntegrationsPage />} />
                      <Route path="integrations/custom-api" element={<CustomApiIntegrationsPage />} />
                      <Route path="settings" element={<WordPressIntegrationsPage />} />
                    </Route>
                  </Route>

                  {/* Catch-all redirect */}
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </BrowserRouter>
            </DashboardProvider>
          </WebsiteProvider>
        </AuthProvider>
      </ToastProvider>
    </ErrorBoundary>
  </QueryClientProvider>
);
}

export default App;
