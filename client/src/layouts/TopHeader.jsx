import React, { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Menu,
  Search,
  Bell,
  Globe,
  Calendar,
  ChevronDown,
  Check,
  User,
  Shield,
  HelpCircle,
  LogOut,
  ExternalLink,
  Sparkles,
  Plus,
  CreditCard
} from 'lucide-react';
import { useDashboard } from '../context/DashboardContext';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useWebsite } from '../context/WebsiteContext';
import { monitoringApi } from '../api/monitoringService';

export const TopHeader = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const { addToast } = useToast();
  const { websites, activeWebsite, switchActiveWebsite } = useWebsite();
  const {
    sidebarCollapsed,
    setMobileSidebarOpen,
    selectedWebsite,
    setSelectedWebsite,
    dateRange,
    setDateRange,
    setSearchModalOpen,
    alerts
  } = useDashboard();

  const [websiteDropdownOpen, setWebsiteDropdownOpen] = useState(false);
  const [dateDropdownOpen, setDateDropdownOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const [monitoringAlerts, setMonitoringAlerts] = useState([]);
  const [unreadAlertsCount, setUnreadAlertsCount] = useState(0);

  // Fetch unread monitoring alerts for notification bell
  const fetchAlerts = React.useCallback(async () => {
    try {
      const data = await monitoringApi.getUnreadAlerts(8);
      setMonitoringAlerts(data.alerts || []);
      setUnreadAlertsCount(data.totalUnread || 0);
    } catch (_) {
      // Quiet fail if offline/unauthed
    }
  }, []);

  React.useEffect(() => {
    fetchAlerts();
    const interval = setInterval(fetchAlerts, 60000); // 1 min poll
    return () => clearInterval(interval);
  }, [fetchAlerts]);

  const handleAlertClick = async (alertItem) => {
    try {
      await monitoringApi.markEventRead(alertItem.id);
      setMonitoringAlerts((prev) => prev.filter((a) => a.id !== alertItem.id));
      setUnreadAlertsCount((c) => Math.max(0, c - 1));
    } catch (_) {}
    setNotificationsOpen(false);
    navigate('/monitoring');
  };

  const currentDisplayDomain = activeWebsite ? activeWebsite.domain : selectedWebsite;

  // Date ranges
  const dateRanges = [
    { id: '7d', label: 'Last 7 days' },
    { id: '30d', label: 'Last 30 days' },
    { id: '90d', label: 'Last 90 days' },
    { id: 'this_month', label: 'This month' }
  ];

  // Map route to breadcrumb title
  const getBreadcrumb = () => {
    switch (location.pathname) {
      case '/':
        return { section: 'Overview', page: 'Dashboard' };
      case '/websites':
        return { section: 'Workspace', page: 'Websites & Domains' };
      case '/backlinks':
        return { section: 'Link Building', page: 'Backlinks' };
      case '/link-acquisition':
        return { section: 'Link Building', page: 'Link Prospecting' };
      case '/prospecting':
        return { section: 'Link Building', page: 'Link Prospecting' };
      case '/marketplace':
        return { section: 'Link Building', page: 'Marketplace' };
      case '/content-planner':
        return { section: 'Content', page: 'Content Planner' };
      case '/monitoring':
        return { section: 'Analytics', page: 'Backlink Monitoring' };
      case '/backlink-audit':
        return { section: 'Analytics', page: 'Backlink Monitoring' };
      case '/seo-tools':
        return { section: 'Analytics', page: 'SEO Tools' };
      case '/assistant':
      case '/ai-assistant':
        return { section: 'AI Intelligence', page: 'AI SEO Assistant' };
      case '/subscription':
      case '/billing':
        return { section: 'System', page: 'Subscription & Billing' };
      case '/admin/discount-tokens':
        return { section: 'Admin', page: 'Discount Tokens' };
      case '/integrations/wordpress':
        return { section: 'Integrations', page: 'WordPress Connections' };
      case '/integrations/custom-api':
        return { section: 'Integrations', page: 'Custom API Connections' };
      case '/settings':
        return { section: 'System', page: 'WordPress & Integrations' };
      default:
        return { section: 'Overview', page: 'Dashboard' };
    }
  };

  const breadcrumb = getBreadcrumb();
  const selectedDateLabel = dateRanges.find((r) => r.id === dateRange)?.label || 'Last 30 days';

  const userInitials = user?.name
    ? user.name
        .split(' ')
        .map((n) => n[0])
        .join('')
        .toUpperCase()
        .slice(0, 2)
    : 'AM';

  const handleSignOut = async () => {
    setProfileDropdownOpen(false);
    await logout();
    addToast('Signed out successfully.', 'info');
    navigate('/login');
  };

  return (
    <header className="sticky top-0 z-40 h-16 bg-[#0B0D10]/85 backdrop-blur-md border-b border-white/[0.06] px-4 sm:px-6 flex items-center justify-between">
      {/* Left: Mobile Toggle & Breadcrumbs */}
      <div className="flex items-center gap-3">
        {/* Mobile menu trigger */}
        <button
          onClick={() => setMobileSidebarOpen(true)}
          className="lg:hidden p-2 rounded-xl text-text-muted hover:text-text-primary hover:bg-white/[0.05] transition-colors"
          title="Open menu"
        >
          <Menu className="w-5 h-5" />
        </button>

        {/* Breadcrumb */}
        <div className="flex items-center gap-1.5 text-xs">
          <span className="text-text-muted hidden sm:inline">{breadcrumb.section}</span>
          <span className="text-text-muted/50 hidden sm:inline">/</span>
          <span className="font-semibold text-text-primary">{breadcrumb.page}</span>
        </div>
      </div>

      {/* Right: Controls & Profile */}
      <div className="flex items-center gap-2 sm:gap-3">
        {/* Website Selector Dropdown */}
        <div className="relative">
          <button
            onClick={() => {
              setWebsiteDropdownOpen(!websiteDropdownOpen);
              setDateDropdownOpen(false);
              setNotificationsOpen(false);
              setProfileDropdownOpen(false);
            }}
            className="flex items-center gap-2 px-2.5 sm:px-3 py-1.5 rounded-xl bg-[#15191E] border border-white/[0.07] hover:border-white/[0.14] text-xs text-text-primary transition-colors"
          >
            <Globe className="w-3.5 h-3.5 text-emerald-400" />
            <span className="font-mono font-medium max-w-[90px] sm:max-w-none truncate">
              {currentDisplayDomain}
            </span>
            <ChevronDown className="w-3 h-3 text-text-muted" />
          </button>

          {websiteDropdownOpen && (
            <div className="absolute right-0 mt-2 w-60 bg-[#15191E] border border-white/[0.1] rounded-xl shadow-elevated p-1.5 z-50">
              <div className="px-2.5 py-1 text-[10px] uppercase font-bold text-text-muted tracking-wider flex items-center justify-between">
                <span>Select Domain</span>
                <span className="text-emerald-400 font-mono text-[9px]">{websites.length} total</span>
              </div>

              <div className="max-h-56 overflow-y-auto space-y-0.5 my-1">
                {websites.length > 0 ? (
                  websites.map((w) => {
                    const isSelected = (activeWebsite?.id === w.id || activeWebsite?._id === w.id) || currentDisplayDomain === w.domain;
                    const isVerified = w.verificationStatus === 'verified';

                    return (
                      <button
                        key={w.id || w._id}
                        onClick={() => {
                          switchActiveWebsite(w.id || w._id);
                          setSelectedWebsite(w.domain);
                          setWebsiteDropdownOpen(false);
                        }}
                        className={`w-full flex items-center justify-between p-2 rounded-lg text-xs transition-colors ${
                          isSelected
                            ? 'bg-emerald-500/10 text-emerald-400 font-semibold'
                            : 'text-text-secondary hover:bg-white/[0.04] hover:text-text-primary'
                        }`}
                      >
                        <div className="flex items-center gap-2 overflow-hidden text-left">
                          <span
                            className={`w-2 h-2 rounded-full flex-shrink-0 ${
                              isVerified ? 'bg-emerald-400' : 'bg-amber-400'
                            }`}
                            title={isVerified ? 'Verified Domain' : 'Pending Verification'}
                          />
                          <div className="truncate">
                            <div className="font-mono text-xs truncate">{w.domain}</div>
                            <div className="text-[10px] text-text-muted truncate">{w.name}</div>
                          </div>
                        </div>
                        {isSelected && <Check className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0 ml-1" />}
                      </button>
                    );
                  })
                ) : (
                  <div className="px-3 py-3 text-xs text-text-muted text-center">
                    No websites added yet
                  </div>
                )}
              </div>

              <button
                onClick={() => {
                  setWebsiteDropdownOpen(false);
                  navigate('/websites');
                }}
                className="w-full flex items-center justify-center gap-1.5 p-2 mt-1 rounded-lg text-xs font-semibold text-emerald-400 hover:bg-emerald-500/10 transition-colors border-t border-white/[0.04]"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Manage Websites</span>
              </button>
            </div>
          )}
        </div>

        {/* Date Range Selector Dropdown */}
        <div className="relative">
          <button
            onClick={() => {
              setDateDropdownOpen(!dateDropdownOpen);
              setWebsiteDropdownOpen(false);
              setNotificationsOpen(false);
              setProfileDropdownOpen(false);
            }}
            className="flex items-center gap-2 px-2.5 sm:px-3 py-1.5 rounded-xl bg-[#15191E] border border-white/[0.07] hover:border-white/[0.14] text-xs text-text-secondary hover:text-text-primary transition-colors"
          >
            <Calendar className="w-3.5 h-3.5 text-text-muted" />
            <span className="hidden md:inline">{selectedDateLabel}</span>
            <ChevronDown className="w-3 h-3 text-text-muted" />
          </button>

          {dateDropdownOpen && (
            <div className="absolute right-0 mt-2 w-44 bg-[#15191E] border border-white/[0.1] rounded-xl shadow-elevated p-1.5 z-50">
              {dateRanges.map((r) => (
                <button
                  key={r.id}
                  onClick={() => {
                    setDateRange(r.id);
                    setDateDropdownOpen(false);
                  }}
                  className={`w-full flex items-center justify-between p-2 rounded-lg text-xs transition-colors ${
                    dateRange === r.id
                      ? 'bg-emerald-500/10 text-emerald-400 font-semibold'
                      : 'text-text-secondary hover:bg-white/[0.04] hover:text-text-primary'
                  }`}
                >
                  <span>{r.label}</span>
                  {dateRange === r.id && <Check className="w-3.5 h-3.5 text-emerald-400" />}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* AI SEO Assistant Quick Nav Button */}
        <button
          onClick={() => navigate('/assistant')}
          className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/20 hover:border-emerald-500/40 text-xs text-emerald-400 hover:text-emerald-300 transition-all shadow-glow-brand group"
          title="Open AI SEO Assistant"
        >
          <Sparkles className="w-3.5 h-3.5 text-emerald-400 group-hover:text-emerald-300 transition-transform group-hover:scale-110" />
          <span className="hidden xl:inline font-medium text-xs">AI Assistant</span>
        </button>

        {/* Global Search Button */}
        <button
          onClick={() => setSearchModalOpen(true)}
          className="flex items-center gap-2 px-2.5 sm:px-3 py-1.5 rounded-xl bg-[#15191E] border border-white/[0.07] hover:border-white/[0.14] text-xs text-text-muted hover:text-text-primary transition-colors"
          title="Search anything (Cmd+K)"
        >
          <Search className="w-3.5 h-3.5 text-text-muted" />
          <span className="hidden lg:inline text-xs">Search...</span>
          <kbd className="hidden lg:inline-block px-1.5 py-0.5 text-[10px] font-mono text-text-muted bg-white/[0.05] border border-white/[0.08] rounded">
            ⌘K
          </kbd>
        </button>

        {/* Notification Bell Dropdown */}
        <div className="relative">
          <button
            onClick={() => {
              setNotificationsOpen(!notificationsOpen);
              setWebsiteDropdownOpen(false);
              setDateDropdownOpen(false);
              setProfileDropdownOpen(false);
              if (!notificationsOpen) fetchAlerts();
            }}
            className="relative p-2 rounded-xl bg-[#15191E] border border-white/[0.07] hover:border-white/[0.14] text-text-secondary hover:text-text-primary transition-colors"
            title="Notifications"
          >
            <Bell className="w-4 h-4" />
            {unreadAlertsCount > 0 && (
              <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-emerald-400 ring-2 ring-[#15191E]" />
            )}
          </button>

          {notificationsOpen && (
            <div className="absolute right-0 mt-2 w-80 bg-[#15191E] border border-white/[0.1] rounded-2xl shadow-elevated p-3 z-50">
              <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/[0.06]">
                <span className="text-xs font-bold text-text-primary">Backlink Alerts</span>
                <span className="text-[10px] font-semibold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                  {unreadAlertsCount} Unread
                </span>
              </div>
              <div className="space-y-2 max-h-60 overflow-y-auto">
                {monitoringAlerts.length === 0 ? (
                  <div className="py-6 text-center text-xs text-text-muted">
                    No unread backlink alerts
                  </div>
                ) : (
                  monitoringAlerts.map((a) => (
                    <div
                      key={a.id}
                      className="p-2.5 rounded-xl bg-white/[0.02] border border-white/[0.04] text-xs hover:border-white/[0.1] transition-colors cursor-pointer"
                      onClick={() => handleAlertClick(a)}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded-full uppercase ${
                            a.eventType === 'new_backlink'
                              ? 'bg-emerald-500/10 text-emerald-400'
                              : a.eventType === 'lost_backlink'
                              ? 'bg-rose-500/10 text-rose-400'
                              : 'bg-amber-500/10 text-amber-400'
                          }`}
                        >
                          {a.eventType.replace('_', ' ')}
                        </span>
                        {a.website?.domain && (
                          <span className="text-[10px] text-text-muted truncate max-w-[100px]">
                            {a.website.domain}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-text-secondary truncate font-medium">
                        {a.sourceDomain || a.sourceUrl}
                      </div>
                      <div className="text-[10px] text-text-muted mt-0.5 truncate">
                        {a.anchorText ? `"${a.anchorText}"` : a.targetUrl}
                      </div>
                    </div>
                  ))
                )}
              </div>
              <div className="pt-2 mt-2 border-t border-white/[0.06] text-center">
                <button
                  onClick={() => {
                    setNotificationsOpen(false);
                    navigate('/monitoring');
                  }}
                  className="text-[11px] font-medium text-emerald-400 hover:underline"
                >
                  View All Monitoring Alerts →
                </button>
              </div>
            </div>
          )}
        </div>

        {/* User Profile Menu */}
        <div className="relative">
          <button
            onClick={() => {
              setProfileDropdownOpen(!profileDropdownOpen);
              setWebsiteDropdownOpen(false);
              setDateDropdownOpen(false);
              setNotificationsOpen(false);
            }}
            className="flex items-center gap-2 p-1 pl-1.5 pr-2 rounded-xl bg-[#15191E] border border-white/[0.07] hover:border-white/[0.14] transition-colors"
          >
            {user?.avatar ? (
              <img
                src={user.avatar}
                alt={user.name}
                className="w-6 h-6 rounded-full object-cover ring-1 ring-emerald-500/30"
              />
            ) : (
              <div className="w-6 h-6 rounded-full bg-gradient-to-tr from-emerald-500 to-teal-300 flex items-center justify-center text-[10px] font-bold text-black">
                {userInitials}
              </div>
            )}
            <span className="hidden sm:inline text-xs font-semibold text-text-primary">
              {user?.name?.split(' ')[0] || 'Alex'}
            </span>
            <ChevronDown className="w-3 h-3 text-text-muted" />
          </button>

          {profileDropdownOpen && (
            <div className="absolute right-0 mt-2 w-56 bg-[#15191E] border border-white/[0.1] rounded-2xl shadow-elevated p-2 z-50">
              <div className="px-3 py-2 border-b border-white/[0.06] mb-1">
                <div className="text-xs font-bold text-text-primary truncate">{user?.name || 'Alex Morgan'}</div>
                <div className="text-[10px] text-text-muted font-mono truncate">{user?.email || 'alex@growthlabs.io'}</div>
                <div className="mt-1 flex items-center gap-1.5">
                  {user?.providers?.includes('google') && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[9px] font-semibold bg-blue-500/10 text-blue-400 border border-blue-500/20">
                      Google
                    </span>
                  )}
                  {user?.providers?.includes('local') && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[9px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                      Email
                    </span>
                  )}
                </div>
              </div>
              <button
                onClick={() => setProfileDropdownOpen(false)}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-text-secondary hover:text-text-primary hover:bg-white/[0.04] transition-colors text-left"
              >
                <User className="w-3.5 h-3.5" />
                <span>Account Profile</span>
              </button>
              <button
                onClick={() => {
                  setProfileDropdownOpen(false);
                  navigate('/subscription');
                }}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-text-secondary hover:text-emerald-400 hover:bg-emerald-500/10 transition-colors text-left"
              >
                <CreditCard className="w-3.5 h-3.5" />
                <span>Subscription & Billing</span>
              </button>
              <button
                onClick={() => setProfileDropdownOpen(false)}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-text-secondary hover:text-text-primary hover:bg-white/[0.04] transition-colors text-left"
              >
                <Shield className="w-3.5 h-3.5" />
                <span>API Keys & Tokens</span>
              </button>
              <div className="my-1 border-t border-white/[0.06]" />
              <button
                onClick={handleSignOut}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-rose-400 hover:bg-rose-500/10 transition-colors text-left font-medium"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
