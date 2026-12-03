import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  Search,
  Globe,
  Bookmark,
  BookmarkCheck,
  FolderPlus,
  History,
  RefreshCw,
  AlertTriangle,
  ArrowUpDown,
  Trash2,
  Layers,
  Filter,
  Sparkles,
  CheckCircle2,
  Database,
  ChevronRight
} from 'lucide-react';
import { keywordService } from '../api/keywordService';
import { topicClusterService } from '../api/topicClusterService';
import { useWebsite } from '../context/WebsiteContext';
import { useToast } from '../context/ToastContext';
import { Modal } from '../components/common/Modal';

const formatNumber = (val) => {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
  return val.toLocaleString();
};

const formatCurrency = (val) => {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
  return `$${val.toFixed(2)}`;
};

const DifficultyBadge = ({ value }) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return <span className="text-xs text-text-muted">Unavailable</span>;
  }
  let color = 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20';
  if (value >= 70) {
    color = 'text-rose-400 bg-rose-500/10 border-rose-500/20';
  } else if (value >= 40) {
    color = 'text-amber-400 bg-amber-500/10 border-amber-500/20';
  }
  return (
    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-xs font-medium rounded-full border ${color}`}>
      {Math.round(value)}
    </span>
  );
};

const IntentBadge = ({ intent }) => {
  if (!intent) return <span className="text-xs text-text-muted">Unavailable</span>;
  const norm = String(intent).toLowerCase();
  const styles =
    norm === 'transactional'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25'
      : norm === 'commercial'
      ? 'bg-amber-500/10 text-amber-300 border-amber-500/20'
      : 'bg-white/[0.06] text-text-secondary border-white/10';
  return (
    <span className={`inline-flex items-center px-2 py-0.5 text-xs capitalize rounded-full border ${styles}`}>
      {norm}
    </span>
  );
};

export const KeywordResearchPage = () => {
  const { activeWebsite } = useWebsite();
  const { addToast } = useToast();
  const websiteId = activeWebsite?.id || activeWebsite?._id || null;

  const [statusData, setStatusData] = useState(null);
  const [loadingStatus, setLoadingStatus] = useState(true);

  const [activeTab, setActiveTab] = useState('results'); // results | saved | history
  const [seedInput, setSeedInput] = useState('');
  const [country, setCountry] = useState('US');
  const [language, setLanguage] = useState('en');
  const [limit, setLimit] = useState(50);
  const [forceRefresh, setForceRefresh] = useState(false);

  const [researching, setResearching] = useState(false);
  const [researchError, setResearchError] = useState(null);
  const [currentResearch, setCurrentResearch] = useState(null);
  const [lastCacheMeta, setLastCacheMeta] = useState(null);

  const [savedKeywords, setSavedKeywords] = useState([]);
  const [loadingSaved, setLoadingSaved] = useState(false);

  const [historyItems, setHistoryItems] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const [clusters, setClusters] = useState([]);
  const [selectedKeywords, setSelectedKeywords] = useState([]);
  const [inspectedRow, setInspectedRow] = useState(null);

  // Filters & sorting
  const [filters, setFilters] = useState({
    search: '',
    minVolume: '',
    maxVolume: '',
    minDifficulty: '',
    maxDifficulty: '',
    intent: 'all',
    competitionLevel: 'all',
    minRelevance: '',
    sortBy: 'searchVolume',
    sortOrder: 'desc'
  });

  // Add to cluster modal state
  const [clusterModalOpen, setClusterModalOpen] = useState(false);
  const [clusterTargetKeywords, setClusterTargetKeywords] = useState([]);
  const [clusterMode, setClusterMode] = useState('existing'); // existing | new
  const [selectedClusterId, setSelectedClusterId] = useState('');
  const [newClusterName, setNewClusterName] = useState('');
  const [newClusterPrimary, setNewClusterPrimary] = useState('');
  const [confirmDuplicateCluster, setConfirmDuplicateCluster] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState(null);
  const [submittingCluster, setSubmittingCluster] = useState(false);

  const loadProviderStatus = useCallback(async () => {
    try {
      setLoadingStatus(true);
      const data = await keywordService.getStatus();
      setStatusData(data);
    } catch (err) {
      console.warn('Keyword provider status check failed:', err.message);
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const loadSavedAndHistory = useCallback(async () => {
    if (!websiteId) {
      setSavedKeywords([]);
      setHistoryItems([]);
      setClusters([]);
      setCurrentResearch(null);
      return;
    }

    try {
      setLoadingSaved(true);
      setLoadingHistory(true);
      const [savedRes, historyRes, clusterRes] = await Promise.all([
        keywordService.getSavedKeywords(websiteId),
        keywordService.getHistory(websiteId, { page: 1, limit: 25 }),
        topicClusterService.listClusters(websiteId)
      ]);
      setSavedKeywords(savedRes?.keywords || []);
      setHistoryItems(historyRes?.history || []);
      const clusterList = clusterRes?.clusters || [];
      setClusters(clusterList);
      if (clusterList.length > 0) {
        setSelectedClusterId((prev) => prev || clusterList[0]._id);
      }
    } catch (err) {
      addToast(err.message || 'Failed to load keyword workspace data.', 'error');
    } finally {
      setLoadingSaved(false);
      setLoadingHistory(false);
    }
  }, [websiteId, addToast]);

  useEffect(() => {
    loadProviderStatus();
  }, [loadProviderStatus]);

  useEffect(() => {
    loadSavedAndHistory();
  }, [loadSavedAndHistory]);

  const handleResearchSubmit = async (e) => {
    e.preventDefault();
    if (!websiteId) {
      addToast('Please select or create a website workspace first.', 'error');
      return;
    }

    const parsedSeeds = seedInput
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (parsedSeeds.length === 0) {
      setResearchError('Enter at least one seed keyword to research.');
      return;
    }

    try {
      setResearching(true);
      setResearchError(null);
      const res = await keywordService.researchKeywords(websiteId, {
        seedKeywords: parsedSeeds,
        country,
        language,
        limit,
        forceRefresh
      });
      setCurrentResearch(res.research);
      setLastCacheMeta({ cached: Boolean(res.cached), cacheSource: res.cacheSource });
      setSelectedKeywords([]);
      setActiveTab('results');
      addToast(
        res.cached
          ? 'Loaded keyword results from cache (no duplicate API charge).'
          : `Retrieved ${res.research?.keywordResults?.length || 0} keywords.`,
        'success'
      );
      await loadSavedAndHistory();
    } catch (err) {
      setResearchError(err.message || 'Keyword research failed.');
      addToast(err.message || 'Keyword research failed.', 'error');
    } finally {
      setResearching(false);
    }
  };

  const handleLoadHistoryItem = async (researchId) => {
    if (!websiteId) return;
    try {
      setResearchError(null);
      const res = await keywordService.getResearchDetails(websiteId, researchId);
      setCurrentResearch(res.research);
      setLastCacheMeta({ cached: true, cacheSource: 'history' });
      setSelectedKeywords([]);
      setActiveTab('results');
    } catch (err) {
      addToast(err.message || 'Failed to open historical research.', 'error');
    }
  };

  const handleDeleteHistoryItem = async (researchId) => {
    if (!websiteId) return;
    try {
      await keywordService.deleteResearch(websiteId, researchId);
      if (currentResearch?._id === researchId) {
        setCurrentResearch(null);
      }
      addToast('Research history entry removed.', 'info');
      await loadSavedAndHistory();
    } catch (err) {
      addToast(err.message || 'Failed to delete research entry.', 'error');
    }
  };

  const handleToggleSaveKeyword = async (row, researchIdOverride = null) => {
    const targetResearchId = researchIdOverride || currentResearch?._id;
    if (!websiteId || !targetResearchId) return;
    const nextSaved = !row.isSaved;

    try {
      await keywordService.toggleSavedKeywords(websiteId, targetResearchId, {
        keywords: [row.keyword],
        isSaved: nextSaved
      });
      if (currentResearch?._id === targetResearchId) {
        setCurrentResearch((prev) =>
          prev
            ? {
                ...prev,
                keywordResults: prev.keywordResults.map((k) =>
                  k.normalizedKeyword === row.normalizedKeyword ? { ...k, isSaved: nextSaved } : k
                )
              }
            : prev
        );
      }
      addToast(nextSaved ? `Saved "${row.keyword}".` : `Removed "${row.keyword}" from saved list.`, 'success');
      await loadSavedAndHistory();
    } catch (err) {
      addToast(err.message || 'Failed to update saved keyword.', 'error');
    }
  };

  const handleSaveSelected = async () => {
    if (!websiteId || !currentResearch?._id || selectedKeywords.length === 0) return;
    try {
      await keywordService.toggleSavedKeywords(websiteId, currentResearch._id, {
        keywords: selectedKeywords,
        isSaved: true
      });
      const selectedSet = new Set(selectedKeywords.map((k) => k.toLowerCase()));
      setCurrentResearch((prev) =>
        prev
          ? {
              ...prev,
              keywordResults: prev.keywordResults.map((k) =>
                selectedSet.has(k.keyword.toLowerCase()) ? { ...k, isSaved: true } : k
              )
            }
          : prev
      );
      addToast(`Saved ${selectedKeywords.length} keyword(s).`, 'success');
      setSelectedKeywords([]);
      await loadSavedAndHistory();
    } catch (err) {
      addToast(err.message || 'Failed saving selected keywords.', 'error');
    }
  };

  const handleRemoveSavedGlobal = async (keyword) => {
    if (!websiteId) return;
    try {
      await keywordService.removeSavedKeyword(websiteId, keyword);
      addToast(`Removed "${keyword}" from saved keywords.`, 'info');
      await loadSavedAndHistory();
    } catch (err) {
      addToast(err.message || 'Failed removing saved keyword.', 'error');
    }
  };

  const openAddToClusterModal = (keywords) => {
    const clean = Array.from(new Set(keywords.map((k) => String(k || '').trim()).filter(Boolean)));
    if (clean.length === 0) return;
    setClusterTargetKeywords(clean);
    setClusterMode(clusters.length > 0 ? 'existing' : 'new');
    setNewClusterPrimary(clean[0]);
    setNewClusterName(clean[0]);
    setDuplicateWarning(null);
    setConfirmDuplicateCluster(false);
    setClusterModalOpen(true);
  };

  const handleSubmitClusterModal = async (e) => {
    e.preventDefault();
    if (!websiteId) return;
    try {
      setSubmittingCluster(true);
      setDuplicateWarning(null);

      if (clusterMode === 'existing') {
        if (!selectedClusterId) {
          addToast('Select a cluster first.', 'error');
          return;
        }
        const res = await topicClusterService.addKeywords(
          websiteId,
          selectedClusterId,
          clusterTargetKeywords
        );
        addToast(
          `Added ${res.addedCount} keyword(s)${
            res.skippedDuplicates?.length
              ? ` (${res.skippedDuplicates.length} duplicate skipped)`
              : ''
          }.`,
          'success'
        );
      } else {
        const secondary = clusterTargetKeywords.filter(
          (k) => k.toLowerCase() !== newClusterPrimary.trim().toLowerCase()
        );
        await topicClusterService.createCluster(websiteId, {
          name: newClusterName,
          primaryKeyword: newClusterPrimary,
          secondaryKeywords: secondary,
          confirmDuplicate: confirmDuplicateCluster
        });
        addToast(`Created topic cluster "${newClusterName}".`, 'success');
      }

      setClusterModalOpen(false);
      setSelectedKeywords([]);
      await loadSavedAndHistory();
    } catch (err) {
      if (err.code === 'DUPLICATE_TOPIC_CLUSTER' || err.data?.code === 'DUPLICATE_TOPIC_CLUSTER') {
        setDuplicateWarning(
          err.data?.existingCluster || { name: newClusterName, primaryKeyword: newClusterPrimary }
        );
      } else {
        addToast(err.message || 'Failed assigning keywords to cluster.', 'error');
      }
    } finally {
      setSubmittingCluster(false);
    }
  };

  const applyClientFilterAndSort = useCallback(
    (rows) => {
      const minVol = filters.minVolume !== '' ? Number(filters.minVolume) : null;
      const maxVol = filters.maxVolume !== '' ? Number(filters.maxVolume) : null;
      const minKd = filters.minDifficulty !== '' ? Number(filters.minDifficulty) : null;
      const maxKd = filters.maxDifficulty !== '' ? Number(filters.maxDifficulty) : null;
      const minRel = filters.minRelevance !== '' ? Number(filters.minRelevance) : null;
      const searchLower = filters.search.trim().toLowerCase();

      const filtered = (rows || []).filter((row) => {
        if (searchLower && !String(row.keyword || '').toLowerCase().includes(searchLower)) return false;
        if (minVol !== null && (row.searchVolume === null || row.searchVolume < minVol)) return false;
        if (maxVol !== null && (row.searchVolume === null || row.searchVolume > maxVol)) return false;
        if (minKd !== null && (row.keywordDifficulty === null || row.keywordDifficulty < minKd)) return false;
        if (maxKd !== null && (row.keywordDifficulty === null || row.keywordDifficulty > maxKd)) return false;
        if (minRel !== null && (row.relevanceScore === null || row.relevanceScore < minRel)) return false;
        if (filters.intent !== 'all' && String(row.searchIntent || '').toLowerCase() !== filters.intent) {
          return false;
        }
        if (
          filters.competitionLevel !== 'all' &&
          String(row.competitionLevel || '').toUpperCase() !== filters.competitionLevel
        ) {
          return false;
        }
        return true;
      });

      const dir = filters.sortOrder === 'asc' ? 1 : -1;
      return [...filtered].sort((a, b) => {
        if (filters.sortBy === 'keyword') {
          return String(a.keyword || '').localeCompare(String(b.keyword || '')) * dir;
        }
        const av = a?.[filters.sortBy];
        const bv = b?.[filters.sortBy];
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        return (av - bv) * dir;
      });
    },
    [filters]
  );

  const visibleResults = useMemo(
    () => applyClientFilterAndSort(currentResearch?.keywordResults || []),
    [currentResearch, applyClientFilterAndSort]
  );

  const visibleSaved = useMemo(
    () => applyClientFilterAndSort(savedKeywords),
    [savedKeywords, applyClientFilterAndSort]
  );

  const toggleSelectKeyword = (kw) => {
    setSelectedKeywords((prev) =>
      prev.includes(kw) ? prev.filter((item) => item !== kw) : [...prev, kw]
    );
  };

  const providerConfigured = statusData?.provider?.configured ?? true;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text-primary tracking-tight flex items-center gap-2.5">
            <Search className="w-6 h-6 text-emerald-400" />
            Keyword Research & Intelligence
          </h1>
          <p className="text-sm text-text-secondary mt-1">
            Discover keywords, inspect search metrics, filter opportunities, and organize terms into content clusters.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {activeWebsite ? (
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs font-medium text-emerald-400">
              <Globe className="w-3.5 h-3.5" />
              <span>{activeWebsite.domain}</span>
            </div>
          ) : (
            <Link
              to="/websites"
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs font-medium text-amber-300"
            >
              Add a website first
            </Link>
          )}
          <Link
            to="/content-planner"
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#1B2026] hover:bg-[#222831] border border-white/[0.08] text-xs font-semibold text-text-primary transition-colors"
          >
            <Layers className="w-4 h-4 text-emerald-400" />
            Content Planner ({clusters.length})
          </Link>
        </div>
      </div>

      {/* DataForSEO Unconfigured Warning Banner */}
      {!loadingStatus && !providerConfigured && (
        <div className="surface-card rounded-2xl p-4 border-amber-500/30 bg-amber-500/5 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-400 flex-shrink-0 mt-0.5" />
          <div className="text-xs text-text-secondary space-y-1">
            <p className="font-semibold text-amber-300">
              Keyword Provider Credentials Missing ({statusData?.provider?.providerName || 'DataForSEO'})
            </p>
            <p>
              Set <code className="text-text-primary font-mono">DATAFORSEO_LOGIN</code> and{' '}
              <code className="text-text-primary font-mono">DATAFORSEO_PASSWORD</code> in{' '}
              <code className="text-text-primary font-mono">server/.env</code> to run live searches. Previously cached or saved keyword research remains accessible below.
            </p>
          </div>
        </div>
      )}

      {/* Search Form */}
      <form onSubmit={handleResearchSubmit} className="surface-card rounded-2xl p-5 space-y-4">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-6">
            <label className="block text-xs font-medium text-text-secondary mb-1.5">
              Seed Keywords (comma or newline separated, up to 10)
            </label>
            <input
              type="text"
              value={seedInput}
              onChange={(e) => setSeedInput(e.target.value)}
              placeholder="e.g. technical seo audit, backlink checker"
              className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3.5 py-2.5 text-sm text-text-primary placeholder:text-text-muted focus:outline-none focus:border-emerald-500/50"
            />
          </div>
          <div className="lg:col-span-2">
            <label className="block text-xs font-medium text-text-secondary mb-1.5">Target Country</label>
            <select
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2.5 text-sm text-text-primary focus:outline-none focus:border-emerald-500/50"
            >
              {(statusData?.countries || [{ code: 'US', name: 'United States' }]).map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name} ({c.code})
                </option>
              ))}
            </select>
          </div>
          <div className="lg:col-span-2">
            <label className="block text-xs font-medium text-text-secondary mb-1.5">Language</label>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2.5 text-sm text-text-primary focus:outline-none focus:border-emerald-500/50"
            >
              {(statusData?.languages || [{ code: 'en', name: 'English' }]).map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name} ({l.code})
                </option>
              ))}
            </select>
          </div>
          <div className="lg:col-span-2 flex items-end">
            <button
              type="submit"
              disabled={researching || !websiteId}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed text-black font-semibold text-sm transition-colors"
            >
              {researching ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  Searching...
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" />
                  Find Keywords
                </>
              )}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-text-muted">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={forceRefresh}
              onChange={(e) => setForceRefresh(e.target.checked)}
              className="rounded border-white/20 bg-[#0B0D10] text-emerald-500 focus:ring-emerald-500"
            />
            <span>Bypass cache (force live provider request)</span>
          </label>
          <div className="flex items-center gap-3">
            <span>Max results:</span>
            <select
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="bg-[#0B0D10] border border-white/[0.08] rounded-lg px-2 py-1 text-xs text-text-primary"
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </div>
        </div>

        {researchError && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-300">
            {researchError}
          </div>
        )}
      </form>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.06] pb-3">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setActiveTab('results')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors ${
              activeTab === 'results'
                ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/25'
                : 'text-text-secondary hover:text-text-primary bg-white/[0.03]'
            }`}
          >
            Research Results ({currentResearch?.keywordResults?.length || 0})
          </button>
          <button
            onClick={() => setActiveTab('saved')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors ${
              activeTab === 'saved'
                ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/25'
                : 'text-text-secondary hover:text-text-primary bg-white/[0.03]'
            }`}
          >
            Saved Keywords ({savedKeywords.length})
          </button>
          <button
            onClick={() => setActiveTab('history')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors ${
              activeTab === 'history'
                ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/25'
                : 'text-text-secondary hover:text-text-primary bg-white/[0.03]'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Research History ({historyItems.length})
          </button>
        </div>

        {activeTab === 'results' && selectedKeywords.length > 0 && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-text-secondary">{selectedKeywords.length} selected</span>
            <button
              type="button"
              onClick={handleSaveSelected}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/25 text-xs font-medium text-emerald-400"
            >
              <BookmarkCheck className="w-3.5 h-3.5" />
              Save Selected
            </button>
            <button
              type="button"
              onClick={() => openAddToClusterModal(selectedKeywords)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-black"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              Add to Cluster
            </button>
          </div>
        )}
      </div>

      {/* Filters (Results & Saved Tabs) */}
      {(activeTab === 'results' || activeTab === 'saved') && (
        <div className="surface-card rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3">
          <div className="lg:col-span-2">
            <div className="relative">
              <Filter className="w-3.5 h-3.5 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={filters.search}
                onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
                placeholder="Filter keyword text..."
                className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-lg pl-8 pr-3 py-1.5 text-xs text-text-primary placeholder:text-text-muted"
              />
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              type="number"
              min="0"
              value={filters.minVolume}
              onChange={(e) => setFilters((f) => ({ ...f, minVolume: e.target.value }))}
              placeholder="Min Vol"
              className="w-1/2 bg-[#0B0D10] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-text-primary"
            />
            <input
              type="number"
              min="0"
              value={filters.maxVolume}
              onChange={(e) => setFilters((f) => ({ ...f, maxVolume: e.target.value }))}
              placeholder="Max Vol"
              className="w-1/2 bg-[#0B0D10] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-text-primary"
            />
          </div>
          <div className="flex items-center gap-1.5">
            <input
              type="number"
              min="0"
              max="100"
              value={filters.minDifficulty}
              onChange={(e) => setFilters((f) => ({ ...f, minDifficulty: e.target.value }))}
              placeholder="Min KD"
              className="w-1/2 bg-[#0B0D10] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-text-primary"
            />
            <input
              type="number"
              min="0"
              max="100"
              value={filters.maxDifficulty}
              onChange={(e) => setFilters((f) => ({ ...f, maxDifficulty: e.target.value }))}
              placeholder="Max KD"
              className="w-1/2 bg-[#0B0D10] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-text-primary"
            />
          </div>
          <select
            value={filters.intent}
            onChange={(e) => setFilters((f) => ({ ...f, intent: e.target.value }))}
            className="bg-[#0B0D10] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-text-primary"
          >
            <option value="all">All Intents</option>
            <option value="informational">Informational</option>
            <option value="commercial">Commercial</option>
            <option value="transactional">Transactional</option>
            <option value="navigational">Navigational</option>
          </select>
          <select
            value={filters.competitionLevel}
            onChange={(e) => setFilters((f) => ({ ...f, competitionLevel: e.target.value }))}
            className="bg-[#0B0D10] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-text-primary"
          >
            <option value="all">All Competition</option>
            <option value="LOW">LOW</option>
            <option value="MEDIUM">MEDIUM</option>
            <option value="HIGH">HIGH</option>
          </select>
          <div className="flex items-center gap-1.5">
            <select
              value={filters.sortBy}
              onChange={(e) => setFilters((f) => ({ ...f, sortBy: e.target.value }))}
              className="flex-1 bg-[#0B0D10] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-text-primary"
            >
              <option value="searchVolume">Volume</option>
              <option value="keywordDifficulty">Difficulty</option>
              <option value="cpc">CPC</option>
              <option value="relevanceScore">Relevance</option>
              <option value="keyword">Keyword</option>
            </select>
            <button
              type="button"
              onClick={() =>
                setFilters((f) => ({ ...f, sortOrder: f.sortOrder === 'desc' ? 'asc' : 'desc' }))
              }
              title="Toggle sort direction"
              className="p-1.5 rounded-lg bg-[#0B0D10] border border-white/[0.08] text-text-secondary hover:text-text-primary"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* TAB 1: Active Results */}
      {activeTab === 'results' && (
        <div className="surface-card rounded-2xl overflow-hidden">
          {currentResearch && (
            <div className="px-5 py-3 border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-xs text-text-secondary bg-[#111419]/60">
              <div className="flex items-center gap-3">
                <span>
                  Seeds: <strong className="text-text-primary">{currentResearch.seedKeywords?.join(', ')}</strong>
                </span>
                <span>
                  {currentResearch.country} / {currentResearch.language?.toUpperCase()}
                </span>
                {lastCacheMeta?.cached && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                    <Database className="w-3 h-3" />
                    Cached ({lastCacheMeta.cacheSource})
                  </span>
                )}
              </div>
              <span>
                Showing {visibleResults.length} of {currentResearch.keywordResults?.length || 0} keywords
              </span>
            </div>
          )}

          {!currentResearch ? (
            <div className="p-12 text-center space-y-2">
              <Search className="w-8 h-8 text-text-muted mx-auto" />
              <p className="text-sm font-medium text-text-primary">No active keyword search loaded</p>
              <p className="text-xs text-text-muted max-w-md mx-auto">
                Enter seed keywords above to query live DataForSEO keyword suggestions, or open a saved search from Research History.
              </p>
            </div>
          ) : visibleResults.length === 0 ? (
            <div className="p-10 text-center text-xs text-text-muted">
              No keywords match your current filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-text-muted bg-[#111419]/40">
                    <th className="py-3 px-4 w-8">
                      <input
                        type="checkbox"
                        checked={
                          visibleResults.length > 0 &&
                          visibleResults.every((r) => selectedKeywords.includes(r.keyword))
                        }
                        onChange={(e) =>
                          setSelectedKeywords(
                            e.target.checked ? visibleResults.map((r) => r.keyword) : []
                          )
                        }
                        className="rounded border-white/20 bg-[#0B0D10]"
                      />
                    </th>
                    <th className="py-3 px-4">Keyword</th>
                    <th className="py-3 px-4 text-right">Volume</th>
                    <th className="py-3 px-4">KD</th>
                    <th className="py-3 px-4 text-right">CPC</th>
                    <th className="py-3 px-4">Competition</th>
                    <th className="py-3 px-4">Intent</th>
                    <th className="py-3 px-4">SERP Info</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05] text-sm">
                  {visibleResults.map((row) => (
                    <tr
                      key={row.normalizedKeyword}
                      className="hover:bg-white/[0.02] transition-colors"
                    >
                      <td className="py-3 px-4">
                        <input
                          type="checkbox"
                          checked={selectedKeywords.includes(row.keyword)}
                          onChange={() => toggleSelectKeyword(row.keyword)}
                          className="rounded border-white/20 bg-[#0B0D10]"
                        />
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setInspectedRow(row)}
                            className="font-medium text-text-primary hover:text-emerald-400 text-left transition-colors"
                          >
                            {row.keyword}
                          </button>
                          {row.isSeedMatch && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/20">
                              Seed
                            </span>
                          )}
                        </div>
                        {row.relatedKeywords?.length > 0 && (
                          <p className="text-[11px] text-text-muted mt-0.5 truncate max-w-xs">
                            Related: {row.relatedKeywords.slice(0, 3).join(', ')}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs text-text-primary">
                        {formatNumber(row.searchVolume)}
                      </td>
                      <td className="py-3 px-4">
                        <DifficultyBadge value={row.keywordDifficulty} />
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs text-text-secondary">
                        {formatCurrency(row.cpc)}
                      </td>
                      <td className="py-3 px-4 text-xs text-text-secondary">
                        {row.competitionLevel || (row.competition !== null ? row.competition.toFixed(2) : 'Unavailable')}
                      </td>
                      <td className="py-3 px-4">
                        <IntentBadge intent={row.searchIntent} />
                      </td>
                      <td className="py-3 px-4 text-xs text-text-secondary">
                        {row.serpInfo ? (
                          <span>
                            {row.serpInfo.hasFeaturedSnippet ? 'Snippet • ' : ''}
                            {row.serpInfo.serpItemTypes?.length
                              ? `${row.serpInfo.serpItemTypes.length} SERP features`
                              : row.serpInfo.seResultsCount !== null
                              ? `${formatNumber(row.serpInfo.seResultsCount)} results`
                              : 'Unavailable'}
                          </span>
                        ) : (
                          <span className="text-text-muted">Unavailable</span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleToggleSaveKeyword(row)}
                            title={row.isSaved ? 'Unsave keyword' : 'Save keyword'}
                            className={`p-1.5 rounded-lg border transition-colors ${
                              row.isSaved
                                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                                : 'bg-white/[0.03] border-white/[0.07] text-text-muted hover:text-text-primary'
                            }`}
                          >
                            {row.isSaved ? (
                              <BookmarkCheck className="w-3.5 h-3.5" />
                            ) : (
                              <Bookmark className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => openAddToClusterModal([row.keyword])}
                            title="Assign to topic cluster"
                            className="p-1.5 rounded-lg bg-white/[0.03] border border-white/[0.07] text-text-muted hover:text-emerald-400 transition-colors"
                          >
                            <FolderPlus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Saved Keywords */}
      {activeTab === 'saved' && (
        <div className="surface-card rounded-2xl overflow-hidden">
          {loadingSaved ? (
            <div className="p-10 text-center text-xs text-text-muted">Loading saved keywords...</div>
          ) : visibleSaved.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <Bookmark className="w-8 h-8 text-text-muted mx-auto" />
              <p className="text-sm font-medium text-text-primary">No saved keywords yet</p>
              <p className="text-xs text-text-muted">
                Bookmark keywords from research results to organize them into topic clusters.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-white/[0.06] text-[11px] uppercase tracking-wider text-text-muted bg-[#111419]/40">
                    <th className="py-3 px-4">Keyword</th>
                    <th className="py-3 px-4 text-right">Volume</th>
                    <th className="py-3 px-4">KD</th>
                    <th className="py-3 px-4">Intent</th>
                    <th className="py-3 px-4">Clusters</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05] text-sm">
                  {visibleSaved.map((row) => (
                    <tr key={row.normalizedKeyword} className="hover:bg-white/[0.02]">
                      <td className="py-3 px-4 font-medium text-text-primary">{row.keyword}</td>
                      <td className="py-3 px-4 text-right font-mono text-xs text-text-primary">
                        {formatNumber(row.searchVolume)}
                      </td>
                      <td className="py-3 px-4">
                        <DifficultyBadge value={row.keywordDifficulty} />
                      </td>
                      <td className="py-3 px-4">
                        <IntentBadge intent={row.searchIntent} />
                      </td>
                      <td className="py-3 px-4">
                        {row.clusters?.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {row.clusters.map((c) => (
                              <span
                                key={c._id}
                                className="px-2 py-0.5 text-[11px] rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                              >
                                {c.name}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-xs text-text-muted">Unassigned</span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openAddToClusterModal([row.keyword])}
                            className="p-1.5 rounded-lg bg-white/[0.03] border border-white/[0.07] text-text-muted hover:text-emerald-400"
                            title="Add to cluster"
                          >
                            <FolderPlus className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveSavedGlobal(row.keyword)}
                            className="p-1.5 rounded-lg bg-white/[0.03] border border-white/[0.07] text-text-muted hover:text-rose-400"
                            title="Remove saved keyword"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Research History */}
      {activeTab === 'history' && (
        <div className="surface-card rounded-2xl overflow-hidden">
          {loadingHistory ? (
            <div className="p-10 text-center text-xs text-text-muted">Loading research history...</div>
          ) : historyItems.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <History className="w-8 h-8 text-text-muted mx-auto" />
              <p className="text-sm font-medium text-text-primary">No research history for this website</p>
              <p className="text-xs text-text-muted">
                Completed searches are saved automatically so you can revisit results without calling external APIs again.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-white/[0.05]">
              {historyItems.map((item) => (
                <div
                  key={item._id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-white/[0.02]"
                >
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-sm text-text-primary">
                        {item.seedKeywords?.join(', ')}
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/[0.05] text-text-secondary">
                        {item.country} / {item.language?.toUpperCase()}
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                        {item.totalResultsCount} keywords
                      </span>
                    </div>
                    <p className="text-xs text-text-muted mt-1">
                      Saved keywords: {item.savedCount || 0} •{' '}
                      {new Date(item.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleLoadHistoryItem(item._id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/25 text-xs font-medium text-emerald-400"
                    >
                      Open
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteHistoryItem(item._id)}
                      className="p-1.5 rounded-lg bg-white/[0.03] border border-white/[0.07] text-text-muted hover:text-rose-400"
                      title="Delete research history entry"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Keyword Detail Drawer Modal */}
      <Modal
        isOpen={Boolean(inspectedRow)}
        onClose={() => setInspectedRow(null)}
        title={inspectedRow?.keyword || 'Keyword Details'}
        subtitle="Provider metrics & related terms"
      >
        {inspectedRow && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="surface-elevated rounded-xl p-3">
                <p className="text-text-muted">Search Volume</p>
                <p className="text-base font-bold text-text-primary mt-1">
                  {formatNumber(inspectedRow.searchVolume)}
                </p>
              </div>
              <div className="surface-elevated rounded-xl p-3">
                <p className="text-text-muted">Difficulty</p>
                <div className="mt-1">
                  <DifficultyBadge value={inspectedRow.keywordDifficulty} />
                </div>
              </div>
              <div className="surface-elevated rounded-xl p-3">
                <p className="text-text-muted">CPC</p>
                <p className="text-base font-bold text-text-primary mt-1">
                  {formatCurrency(inspectedRow.cpc)}
                </p>
              </div>
              <div className="surface-elevated rounded-xl p-3">
                <p className="text-text-muted">Intent</p>
                <div className="mt-1">
                  <IntentBadge intent={inspectedRow.searchIntent} />
                </div>
              </div>
            </div>

            <div>
              <p className="font-semibold text-text-secondary mb-1.5">SERP Features & Info</p>
              {inspectedRow.serpInfo ? (
                <div className="surface-elevated rounded-xl p-3 space-y-1 text-text-secondary">
                  <p>
                    Results Count: {formatNumber(inspectedRow.serpInfo.seResultsCount)} • Featured Snippet:{' '}
                    {inspectedRow.serpInfo.hasFeaturedSnippet === null
                      ? 'Unavailable'
                      : inspectedRow.serpInfo.hasFeaturedSnippet
                      ? 'Yes'
                      : 'No'}
                  </p>
                  {inspectedRow.serpInfo.serpItemTypes?.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-1">
                      {inspectedRow.serpInfo.serpItemTypes.map((type) => (
                        <span
                          key={type}
                          className="px-2 py-0.5 rounded bg-white/[0.05] text-text-primary text-[11px]"
                        >
                          {type}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-text-muted">SERP info unavailable for this keyword.</p>
              )}
            </div>

            <div>
              <p className="font-semibold text-text-secondary mb-1.5">Related Keywords</p>
              {inspectedRow.relatedKeywords?.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {inspectedRow.relatedKeywords.map((rel) => (
                    <span
                      key={rel}
                      className="px-2.5 py-1 rounded-lg bg-[#0B0D10] border border-white/[0.08] text-text-primary"
                    >
                      {rel}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-text-muted">No related keywords returned.</p>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Assign to Cluster Modal */}
      <Modal
        isOpen={clusterModalOpen}
        onClose={() => setClusterModalOpen(false)}
        title="Assign Keywords to Topic Cluster"
        subtitle={`${clusterTargetKeywords.length} keyword(s): ${clusterTargetKeywords.slice(0, 3).join(', ')}${
          clusterTargetKeywords.length > 3 ? '...' : ''
        }`}
      >
        <form onSubmit={handleSubmitClusterModal} className="space-y-4">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setClusterMode('existing')}
              disabled={clusters.length === 0}
              className={`flex-1 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                clusterMode === 'existing'
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                  : 'bg-[#0B0D10] border-white/[0.08] text-text-secondary disabled:opacity-40'
              }`}
            >
              Existing Cluster ({clusters.length})
            </button>
            <button
              type="button"
              onClick={() => setClusterMode('new')}
              className={`flex-1 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                clusterMode === 'new'
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                  : 'bg-[#0B0D10] border-white/[0.08] text-text-secondary'
              }`}
            >
              Create New Cluster
            </button>
          </div>

          {clusterMode === 'existing' ? (
            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1.5">
                Select Cluster
              </label>
              <select
                value={selectedClusterId}
                onChange={(e) => setSelectedClusterId(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2.5 text-sm text-text-primary"
              >
                {clusters.map((c) => (
                  <option key={c._id} value={c._id}>
                    {c.name} (Primary: {c.primaryKeyword})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1">
                  Cluster Name
                </label>
                <input
                  type="text"
                  required
                  value={newClusterName}
                  onChange={(e) => setNewClusterName(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-text-primary"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1">
                  Primary Keyword
                </label>
                <input
                  type="text"
                  required
                  value={newClusterPrimary}
                  onChange={(e) => setNewClusterPrimary(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-text-primary"
                />
              </div>
              {duplicateWarning && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-200 space-y-2">
                  <p>
                    Duplicate detected: Cluster <strong>{duplicateWarning.name}</strong> already targets{' '}
                    <strong>{duplicateWarning.primaryKeyword}</strong>.
                  </p>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmDuplicateCluster}
                      onChange={(e) => setConfirmDuplicateCluster(e.target.checked)}
                      className="rounded border-white/20 bg-[#0B0D10]"
                    />
                    <span>Confirm creating duplicate cluster anyway</span>
                  </label>
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setClusterModalOpen(false)}
              className="px-4 py-2 rounded-xl bg-white/[0.05] text-xs font-semibold text-text-secondary hover:text-text-primary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submittingCluster}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-black"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              {submittingCluster ? 'Saving...' : 'Assign Keywords'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
