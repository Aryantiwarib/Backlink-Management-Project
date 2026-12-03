import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  Layers,
  Plus,
  Sparkles,
  Globe,
  Trash2,
  Save,
  BookOpen,
  FileText,
  X,
  AlertTriangle,
  Search,
  CheckCircle2,
  Tag
} from 'lucide-react';
import { topicClusterService } from '../api/topicClusterService';
import { keywordService } from '../api/keywordService';
import { useWebsite } from '../context/WebsiteContext';
import { useToast } from '../context/ToastContext';
import { Modal } from '../components/common/Modal';

const formatNumber = (val) => (typeof val === 'number' && Number.isFinite(val) ? val.toLocaleString() : '—');
const formatCurrency = (val) => (typeof val === 'number' && Number.isFinite(val) ? `$${val.toFixed(2)}` : '—');

export const ContentPlannerPage = () => {
  const { activeWebsite } = useWebsite();
  const { addToast } = useToast();
  const websiteId = activeWebsite?.id || activeWebsite?._id || null;

  const [clusters, setClusters] = useState([]);
  const [savedKeywords, setSavedKeywords] = useState([]);
  const [historyItems, setHistoryItems] = useState([]);
  const [loading, setLoading] = useState(true);

  const [selectedClusterId, setSelectedClusterId] = useState(null);
  const [editorState, setEditorState] = useState(null);
  const [savingCluster, setSavingCluster] = useState(false);
  const [updateDuplicateInfo, setUpdateDuplicateInfo] = useState(null);
  const [confirmUpdateDuplicate, setConfirmUpdateDuplicate] = useState(false);

  // Add keyword / supporting topic controls inside editor
  const [manualKwInput, setManualKwInput] = useState('');
  const [pickedSavedKw, setPickedSavedKw] = useState('');
  const [newArticleTitle, setNewArticleTitle] = useState('');
  const [newArticleKeyword, setNewArticleKeyword] = useState('');
  const [newArticleIntent, setNewArticleIntent] = useState('informational');
  const [newArticleNotes, setNewArticleNotes] = useState('');

  // Create Manual Cluster modal
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    name: '',
    primaryKeyword: '',
    secondaryKeywordsText: '',
    pillarTitle: '',
    pillarAngle: '',
    confirmDuplicate: false
  });
  const [createDupWarning, setCreateDupWarning] = useState(null);
  const [creating, setCreating] = useState(false);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  // AI Auto-Cluster modal
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiSourceMode, setAiSourceMode] = useState('saved'); // saved | history | custom
  const [aiResearchId, setAiResearchId] = useState('');
  const [aiCustomInput, setAiCustomInput] = useState('');
  const [aiTargetCount, setAiTargetCount] = useState('');
  const [aiRunning, setAiRunning] = useState(false);
  const [aiPreview, setAiPreview] = useState(null);
  const [aiConfirmDuplicates, setAiConfirmDuplicates] = useState(false);
  const [aiSaving, setAiSaving] = useState(false);

  const loadWorkspace = useCallback(async () => {
    if (!websiteId) {
      setClusters([]);
      setSavedKeywords([]);
      setHistoryItems([]);
      setSelectedClusterId(null);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      const [clusterRes, savedRes, historyRes] = await Promise.all([
        topicClusterService.listClusters(websiteId),
        keywordService.getSavedKeywords(websiteId),
        keywordService.getHistory(websiteId, { page: 1, limit: 20 })
      ]);
      const list = clusterRes?.clusters || [];
      setClusters(list);
      setSavedKeywords(savedRes?.keywords || []);
      const hist = historyRes?.history || [];
      setHistoryItems(hist);
      if (hist.length > 0) {
        setAiResearchId((prev) => prev || hist[0]._id);
      }

      if (list.length > 0) {
        setSelectedClusterId((prev) => {
          const exists = list.some((c) => c._id === prev);
          return exists ? prev : list[0]._id;
        });
      } else {
        setSelectedClusterId(null);
      }
    } catch (err) {
      addToast(err.message || 'Failed to load content planner data.', 'error');
    } finally {
      setLoading(false);
    }
  }, [websiteId, addToast]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  const activeCluster = clusters.find((c) => c._id === selectedClusterId) || null;

  useEffect(() => {
    if (!activeCluster) {
      setEditorState(null);
      setUpdateDuplicateInfo(null);
      setConfirmUpdateDuplicate(false);
      return;
    }
    setEditorState({
      name: activeCluster.name || '',
      primaryKeyword: activeCluster.primaryKeyword || '',
      pillarTopic: {
        title: activeCluster.pillarTopic?.title || '',
        targetKeyword: activeCluster.pillarTopic?.targetKeyword || activeCluster.primaryKeyword || '',
        angle: activeCluster.pillarTopic?.angle || ''
      },
      supportingTopics: Array.isArray(activeCluster.supportingTopics)
        ? activeCluster.supportingTopics.map((t) => ({ ...t }))
        : []
    });
    setUpdateDuplicateInfo(null);
    setConfirmUpdateDuplicate(false);
  }, [activeCluster]);

  const handleSaveClusterChanges = async (e) => {
    e.preventDefault();
    if (!websiteId || !activeCluster || !editorState) return;
    try {
      setSavingCluster(true);
      setUpdateDuplicateInfo(null);
      await topicClusterService.updateCluster(websiteId, activeCluster._id, {
        name: editorState.name,
        primaryKeyword: editorState.primaryKeyword,
        pillarTopic: editorState.pillarTopic,
        supportingTopics: editorState.supportingTopics,
        confirmDuplicate: confirmUpdateDuplicate
      });
      addToast('Topic cluster updated.', 'success');
      await loadWorkspace();
    } catch (err) {
      if (err.code === 'DUPLICATE_TOPIC_CLUSTER' || err.data?.code === 'DUPLICATE_TOPIC_CLUSTER') {
        setUpdateDuplicateInfo(err.data?.existingCluster || { name: editorState.name });
      } else {
        addToast(err.message || 'Failed updating topic cluster.', 'error');
      }
    } finally {
      setSavingCluster(false);
    }
  };

  const handleAddKeywordsToActive = async (kwList) => {
    if (!websiteId || !activeCluster) return;
    const clean = kwList.map((k) => String(k || '').trim()).filter(Boolean);
    if (clean.length === 0) return;

    try {
      const res = await topicClusterService.addKeywords(websiteId, activeCluster._id, clean);
      addToast(
        res.addedCount > 0
          ? `Added ${res.addedCount} keyword(s) to cluster.`
          : 'Keyword is already assigned to this cluster.',
        res.addedCount > 0 ? 'success' : 'info'
      );
      setManualKwInput('');
      setPickedSavedKw('');
      await loadWorkspace();
    } catch (err) {
      addToast(err.message || 'Failed adding keyword.', 'error');
    }
  };

  const handleRemoveSecondaryKeyword = async (keyword) => {
    if (!websiteId || !activeCluster) return;
    try {
      await topicClusterService.removeKeyword(websiteId, activeCluster._id, keyword);
      addToast(`Removed "${keyword}" from cluster.`, 'info');
      await loadWorkspace();
    } catch (err) {
      addToast(err.message || 'Failed removing keyword.', 'error');
    }
  };

  const handleAddSupportingTopic = () => {
    if (!newArticleTitle.trim()) {
      addToast('Enter a supporting article title.', 'error');
      return;
    }
    setEditorState((prev) => ({
      ...prev,
      supportingTopics: [
        ...(prev?.supportingTopics || []),
        {
          title: newArticleTitle.trim(),
          targetKeyword: newArticleKeyword.trim(),
          searchIntent: newArticleIntent,
          keywords: newArticleKeyword.trim() ? [newArticleKeyword.trim()] : [],
          status: 'planned',
          notes: newArticleNotes.trim()
        }
      ]
    }));
    setNewArticleTitle('');
    setNewArticleKeyword('');
    setNewArticleNotes('');
  };

  const handleRemoveSupportingTopic = (idx) => {
    setEditorState((prev) => ({
      ...prev,
      supportingTopics: prev.supportingTopics.filter((_, i) => i !== idx)
    }));
  };

  const handleCreateManualCluster = async (e) => {
    e.preventDefault();
    if (!websiteId) return;

    const secondaryKeywords = createForm.secondaryKeywordsText
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      setCreating(true);
      setCreateDupWarning(null);
      const res = await topicClusterService.createCluster(websiteId, {
        name: createForm.name,
        primaryKeyword: createForm.primaryKeyword,
        secondaryKeywords,
        pillarTopic: {
          title: createForm.pillarTitle || createForm.name,
          targetKeyword: createForm.primaryKeyword,
          angle: createForm.pillarAngle
        },
        confirmDuplicate: createForm.confirmDuplicate
      });
      addToast(`Created cluster "${res.cluster?.name}".`, 'success');
      setCreateModalOpen(false);
      setCreateForm({
        name: '',
        primaryKeyword: '',
        secondaryKeywordsText: '',
        pillarTitle: '',
        pillarAngle: '',
        confirmDuplicate: false
      });
      await loadWorkspace();
      if (res.cluster?._id) setSelectedClusterId(res.cluster._id);
    } catch (err) {
      if (err.code === 'DUPLICATE_TOPIC_CLUSTER' || err.data?.code === 'DUPLICATE_TOPIC_CLUSTER') {
        setCreateDupWarning(
          err.data?.existingCluster || {
            name: createForm.name,
            primaryKeyword: createForm.primaryKeyword
          }
        );
      } else {
        addToast(err.message || 'Failed creating topic cluster.', 'error');
      }
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmDeleteCluster = async () => {
    if (!websiteId || !deleteTarget) return;
    try {
      setDeleting(true);
      await topicClusterService.deleteCluster(websiteId, deleteTarget._id);
      addToast(`Deleted cluster "${deleteTarget.name}" (research history preserved).`, 'info');
      setDeleteTarget(null);
      await loadWorkspace();
    } catch (err) {
      addToast(err.message || 'Failed deleting cluster.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const buildAiPayload = (save = false) => {
    const base = {
      save,
      confirmDuplicate: aiConfirmDuplicates,
      ...(aiTargetCount ? { targetClusterCount: Number(aiTargetCount) } : {})
    };
    if (aiSourceMode === 'custom') {
      base.keywords = aiCustomInput
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (aiSourceMode === 'history') {
      base.researchId = aiResearchId;
    } else {
      base.keywords = savedKeywords.map((k) => k.keyword);
    }
    return base;
  };

  const handleRunAiPreview = async () => {
    if (!websiteId) return;
    try {
      setAiRunning(true);
      setAiPreview(null);
      const res = await topicClusterService.aiGroupKeywords(websiteId, buildAiPayload(false));
      setAiPreview(res);
    } catch (err) {
      addToast(err.message || 'AI topic clustering failed.', 'error');
    } finally {
      setAiRunning(false);
    }
  };

  const handleSaveAiClusters = async () => {
    if (!websiteId) return;
    try {
      setAiSaving(true);
      const res = await topicClusterService.aiGroupKeywords(websiteId, buildAiPayload(true));
      addToast(
        `Saved ${res.clusters?.length || 0} AI cluster(s)${
          res.skippedDuplicates?.length
            ? ` (${res.skippedDuplicates.length} duplicate skipped)`
            : ''
        }.`,
        'success'
      );
      setAiModalOpen(false);
      setAiPreview(null);
      await loadWorkspace();
    } catch (err) {
      addToast(err.message || 'Failed saving AI clusters.', 'error');
    } finally {
      setAiSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text-primary tracking-tight flex items-center gap-2.5">
            <Layers className="w-6 h-6 text-emerald-400" />
            Topic Clusters & Content Planner
          </h1>
          <p className="text-sm text-text-secondary mt-1">
            Group keywords into pillar topics and supporting article plans ready for AI content production.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {activeWebsite && (
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs font-medium text-emerald-400">
              <Globe className="w-3.5 h-3.5" />
              <span>{activeWebsite.domain}</span>
            </div>
          )}
          <Link
            to="/keyword-research"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#1B2026] hover:bg-[#222831] border border-white/[0.08] text-xs font-semibold text-text-primary"
          >
            <Search className="w-3.5 h-3.5 text-emerald-400" />
            Keyword Research
          </Link>
          <button
            type="button"
            disabled={!websiteId}
            onClick={() => {
              setAiPreview(null);
              setAiConfirmDuplicates(false);
              setAiModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-xs font-semibold text-emerald-400 disabled:opacity-40"
          >
            <Sparkles className="w-3.5 h-3.5" />
            AI Auto-Cluster
          </button>
          <button
            type="button"
            disabled={!websiteId}
            onClick={() => {
              setCreateDupWarning(null);
              setCreateModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-black disabled:opacity-40"
          >
            <Plus className="w-3.5 h-3.5" />
            New Cluster
          </button>
        </div>
      </div>

      {loading ? (
        <div className="surface-card rounded-2xl p-12 text-center text-xs text-text-muted">
          Loading content clusters...
        </div>
      ) : clusters.length === 0 ? (
        <div className="surface-card rounded-2xl p-12 text-center space-y-3">
          <Layers className="w-9 h-9 text-text-muted mx-auto" />
          <h3 className="text-base font-semibold text-text-primary">No topic clusters yet</h3>
          <p className="text-xs text-text-muted max-w-md mx-auto">
            Create a topic cluster manually or use AI Auto-Cluster to organize your researched keywords into pillar and supporting article plans.
          </p>
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => setCreateModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-black"
            >
              <Plus className="w-3.5 h-3.5" />
              Create First Cluster
            </button>
            <Link
              to="/keyword-research"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.08] text-xs font-semibold text-text-primary"
            >
              <Search className="w-3.5 h-3.5" />
              Research Keywords
            </Link>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Cluster List */}
          <div className="lg:col-span-4 space-y-3">
            {clusters.map((cluster) => {
              const selected = cluster._id === selectedClusterId;
              return (
                <button
                  key={cluster._id}
                  type="button"
                  onClick={() => setSelectedClusterId(cluster._id)}
                  className={`w-full text-left p-4 rounded-2xl border transition-all ${
                    selected
                      ? 'bg-emerald-500/10 border-emerald-500/35 shadow-glow-brand'
                      : 'surface-card surface-hover'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-semibold text-sm text-text-primary">{cluster.name}</h3>
                    {cluster.generationSource === 'ai' && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/20">
                        AI
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-emerald-400 mt-1 font-medium">
                    Primary: {cluster.primaryKeyword}
                  </p>
                  <div className="flex items-center gap-3 mt-2 text-[11px] text-text-muted">
                    <span>{1 + (cluster.secondaryKeywords?.length || 0)} keywords</span>
                    <span>•</span>
                    <span>{cluster.supportingTopics?.length || 0} supporting articles</span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Cluster Editor & Content Plan */}
          {activeCluster && editorState && (
            <div className="lg:col-span-8 space-y-6">
              <form onSubmit={handleSaveClusterChanges} className="surface-card rounded-2xl p-6 space-y-5">
                <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] pb-4">
                  <div>
                    <h2 className="text-lg font-semibold text-text-primary">{activeCluster.name}</h2>
                    <p className="text-xs text-text-muted">
                      Updated {new Date(activeCluster.updatedAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(activeCluster)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/25 text-xs font-semibold text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete
                    </button>
                    <button
                      type="submit"
                      disabled={savingCluster}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-black"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {savingCluster ? 'Saving...' : 'Save Cluster'}
                    </button>
                  </div>
                </div>

                {updateDuplicateInfo && (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-200 space-y-2">
                    <p>
                      Another cluster (<strong>{updateDuplicateInfo.name}</strong>) already uses this name or primary keyword.
                    </p>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={confirmUpdateDuplicate}
                        onChange={(e) => setConfirmUpdateDuplicate(e.target.checked)}
                        className="rounded border-white/20 bg-[#0B0D10]"
                      />
                      <span>Confirm saving duplicate topic cluster</span>
                    </label>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-text-secondary mb-1">
                      Cluster Name
                    </label>
                    <input
                      type="text"
                      required
                      value={editorState.name}
                      onChange={(e) => setEditorState((s) => ({ ...s, name: e.target.value }))}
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
                      value={editorState.primaryKeyword}
                      onChange={(e) =>
                        setEditorState((s) => ({ ...s, primaryKeyword: e.target.value }))
                      }
                      className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-text-primary"
                    />
                  </div>
                </div>

                {/* Pillar Topic Plan */}
                <div className="surface-elevated rounded-xl p-4 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
                    <BookOpen className="w-4 h-4" />
                    Pillar Topic Blueprint
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] text-text-muted mb-1">Pillar Article Title</label>
                      <input
                        type="text"
                        value={editorState.pillarTopic.title}
                        onChange={(e) =>
                          setEditorState((s) => ({
                            ...s,
                            pillarTopic: { ...s.pillarTopic, title: e.target.value }
                          }))
                        }
                        placeholder="e.g. Complete Guide to Technical SEO Audits"
                        className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-lg px-3 py-2 text-xs text-text-primary"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-text-muted mb-1">Target Keyword</label>
                      <input
                        type="text"
                        value={editorState.pillarTopic.targetKeyword}
                        onChange={(e) =>
                          setEditorState((s) => ({
                            ...s,
                            pillarTopic: { ...s.pillarTopic, targetKeyword: e.target.value }
                          }))
                        }
                        className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-lg px-3 py-2 text-xs text-text-primary"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] text-text-muted mb-1">Editorial Angle / Notes</label>
                    <textarea
                      rows={2}
                      value={editorState.pillarTopic.angle}
                      onChange={(e) =>
                        setEditorState((s) => ({
                          ...s,
                          pillarTopic: { ...s.pillarTopic, angle: e.target.value }
                        }))
                      }
                      placeholder="Core audience takeaway, structure, and internal linking goal..."
                      className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-lg px-3 py-2 text-xs text-text-primary"
                    />
                  </div>
                </div>

                {/* Supporting Articles Plan */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-text-primary flex items-center gap-2">
                      <FileText className="w-4 h-4 text-emerald-400" />
                      Supporting Article Ideas ({editorState.supportingTopics.length})
                    </h3>
                    <span className="text-[11px] text-text-muted">Ready for Content Studio</span>
                  </div>

                  {editorState.supportingTopics.length > 0 && (
                    <div className="space-y-2">
                      {editorState.supportingTopics.map((topic, idx) => (
                        <div
                          key={topic._id || `${topic.title}-${idx}`}
                          className="p-3 rounded-xl bg-[#0B0D10] border border-white/[0.07] flex items-start justify-between gap-3"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-semibold text-text-primary">{topic.title}</span>
                              {topic.searchIntent && (
                                <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/[0.06] text-text-secondary capitalize">
                                  {topic.searchIntent}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-text-muted">
                              Target: {topic.targetKeyword || '—'}
                              {topic.keywords?.length > 0 ? ` • Keywords: ${topic.keywords.join(', ')}` : ''}
                            </p>
                            {topic.notes && <p className="text-[11px] text-text-secondary">{topic.notes}</p>}
                          </div>
                          <button
                            type="button"
                            onClick={() => handleRemoveSupportingTopic(idx)}
                            className="p-1 text-text-muted hover:text-rose-400"
                            title="Remove supporting article"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="p-3 rounded-xl bg-[#0B0D10]/70 border border-dashed border-white/[0.1] space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={newArticleTitle}
                        onChange={(e) => setNewArticleTitle(e.target.value)}
                        placeholder="Supporting article title..."
                        className="bg-[#15191E] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-text-primary"
                      />
                      <input
                        type="text"
                        value={newArticleKeyword}
                        onChange={(e) => setNewArticleKeyword(e.target.value)}
                        placeholder="Target keyword"
                        className="bg-[#15191E] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-text-primary"
                      />
                      <select
                        value={newArticleIntent}
                        onChange={(e) => setNewArticleIntent(e.target.value)}
                        className="bg-[#15191E] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-text-primary"
                      >
                        <option value="informational">Informational</option>
                        <option value="commercial">Commercial</option>
                        <option value="transactional">Transactional</option>
                        <option value="navigational">Navigational</option>
                      </select>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newArticleNotes}
                        onChange={(e) => setNewArticleNotes(e.target.value)}
                        placeholder="Brief notes (remember to click Save Cluster)"
                        className="flex-1 bg-[#15191E] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-text-primary"
                      />
                      <button
                        type="button"
                        onClick={handleAddSupportingTopic}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/25 text-xs font-medium text-emerald-400"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add Idea
                      </button>
                    </div>
                  </div>
                </div>
              </form>

              {/* Cluster Keywords Panel */}
              <div className="surface-card rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2">
                    <Tag className="w-4 h-4 text-emerald-400" />
                    Assigned Keywords ({1 + (activeCluster.secondaryKeywords?.length || 0)})
                  </h3>
                </div>

                {/* Add keywords controls */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={manualKwInput}
                      onChange={(e) => setManualKwInput(e.target.value)}
                      placeholder="Add secondary keyword(s), comma-separated"
                      className="flex-1 bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-text-primary"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        handleAddKeywordsToActive(manualKwInput.split(',').map((s) => s.trim()))
                      }
                      className="px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-black"
                    >
                      Add
                    </button>
                  </div>
                  <div className="flex gap-2">
                    <select
                      value={pickedSavedKw}
                      onChange={(e) => setPickedSavedKw(e.target.value)}
                      className="flex-1 bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-text-primary"
                    >
                      <option value="">Assign from saved keywords ({savedKeywords.length})...</option>
                      {savedKeywords.map((k) => (
                        <option key={k.normalizedKeyword} value={k.keyword}>
                          {k.keyword} ({formatNumber(k.searchVolume)})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!pickedSavedKw}
                      onClick={() => handleAddKeywordsToActive([pickedSavedKw])}
                      className="px-3 py-2 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] disabled:opacity-40 text-xs font-semibold text-text-primary"
                    >
                      Assign
                    </button>
                  </div>
                </div>

                {/* Keywords table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-white/[0.06] text-text-muted uppercase">
                        <th className="py-2.5 px-3">Role / Keyword</th>
                        <th className="py-2.5 px-3 text-right">Volume</th>
                        <th className="py-2.5 px-3">KD</th>
                        <th className="py-2.5 px-3 text-right">CPC</th>
                        <th className="py-2.5 px-3">Intent</th>
                        <th className="py-2.5 px-3 text-right">Remove</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05]">
                      <tr className="bg-emerald-500/[0.04]">
                        <td className="py-2.5 px-3 font-semibold text-text-primary">
                          <span className="mr-2 px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 text-[10px]">
                            Primary
                          </span>
                          {activeCluster.primaryKeyword}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono">
                          {formatNumber(activeCluster.primaryKeywordMetrics?.searchVolume)}
                        </td>
                        <td className="py-2.5 px-3">
                          {activeCluster.primaryKeywordMetrics?.keywordDifficulty ?? 'Unavailable'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono">
                          {formatCurrency(activeCluster.primaryKeywordMetrics?.cpc)}
                        </td>
                        <td className="py-2.5 px-3 capitalize">
                          {activeCluster.primaryKeywordMetrics?.searchIntent || 'Unavailable'}
                        </td>
                        <td className="py-2.5 px-3 text-right text-text-muted">—</td>
                      </tr>
                      {(activeCluster.secondaryKeywords || []).map((kw) => (
                        <tr key={kw.normalizedKeyword}>
                          <td className="py-2.5 px-3 text-text-primary">{kw.keyword}</td>
                          <td className="py-2.5 px-3 text-right font-mono">
                            {formatNumber(kw.searchVolume)}
                          </td>
                          <td className="py-2.5 px-3">{kw.keywordDifficulty ?? 'Unavailable'}</td>
                          <td className="py-2.5 px-3 text-right font-mono">
                            {formatCurrency(kw.cpc)}
                          </td>
                          <td className="py-2.5 px-3 capitalize">{kw.searchIntent || 'Unavailable'}</td>
                          <td className="py-2.5 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => handleRemoveSecondaryKeyword(kw.keyword)}
                              className="p-1 text-text-muted hover:text-rose-400"
                              title="Remove secondary keyword"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Create Cluster Modal */}
      <Modal
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        title="Create Topic Cluster"
        subtitle="Organize primary and secondary keywords around a pillar content asset"
      >
        <form onSubmit={handleCreateManualCluster} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1">Cluster Name</label>
            <input
              type="text"
              required
              value={createForm.name}
              onChange={(e) => setCreateForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="e.g. Technical SEO Audits"
              className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-text-primary"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1">Primary Keyword</label>
            <input
              type="text"
              required
              value={createForm.primaryKeyword}
              onChange={(e) => setCreateForm((f) => ({ ...f, primaryKeyword: e.target.value }))}
              placeholder="e.g. technical seo audit"
              className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-text-primary"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1">
              Secondary Keywords (comma or newline separated)
            </label>
            <textarea
              rows={2}
              value={createForm.secondaryKeywordsText}
              onChange={(e) =>
                setCreateForm((f) => ({ ...f, secondaryKeywordsText: e.target.value }))
              }
              placeholder="crawl budget optimization, core web vitals checklist"
              className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-text-primary"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1">
              Pillar Topic Title (optional)
            </label>
            <input
              type="text"
              value={createForm.pillarTitle}
              onChange={(e) => setCreateForm((f) => ({ ...f, pillarTitle: e.target.value }))}
              className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-text-primary"
            />
          </div>

          {createDupWarning && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-200 space-y-2">
              <p>
                Duplicate warning: Cluster <strong>{createDupWarning.name}</strong> already targets{' '}
                <strong>{createDupWarning.primaryKeyword}</strong>.
              </p>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={createForm.confirmDuplicate}
                  onChange={(e) =>
                    setCreateForm((f) => ({ ...f, confirmDuplicate: e.target.checked }))
                  }
                  className="rounded border-white/20 bg-[#0B0D10]"
                />
                <span>Confirm creating duplicate cluster</span>
              </label>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCreateModalOpen(false)}
              className="px-4 py-2 rounded-xl bg-white/[0.05] text-xs font-semibold text-text-secondary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-black"
            >
              {creating ? 'Creating...' : 'Create Cluster'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete Topic Cluster"
        subtitle="Your original keyword research history will remain untouched."
      >
        {deleteTarget && (
          <div className="space-y-4">
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
              <p>
                Are you sure you want to delete <strong>{deleteTarget.name}</strong>? Saved keywords and research history remain intact.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl bg-white/[0.05] text-xs font-semibold text-text-secondary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDeleteCluster}
                className="px-4 py-2 rounded-xl bg-rose-500 hover:bg-rose-600 text-xs font-semibold text-white"
              >
                {deleting ? 'Deleting...' : 'Delete Cluster'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* AI Auto-Cluster Modal */}
      <Modal
        isOpen={aiModalOpen}
        onClose={() => setAiModalOpen(false)}
        title="AI-Powered Topic Clustering"
        subtitle="Organizes your researched keywords by topic and intent without inventing provider metrics."
        maxWidth="max-w-2xl"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setAiSourceMode('saved')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border ${
                aiSourceMode === 'saved'
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                  : 'bg-[#0B0D10] border-white/[0.08] text-text-secondary'
              }`}
            >
              Saved Keywords ({savedKeywords.length})
            </button>
            <button
              type="button"
              onClick={() => setAiSourceMode('history')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border ${
                aiSourceMode === 'history'
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                  : 'bg-[#0B0D10] border-white/[0.08] text-text-secondary'
              }`}
            >
              Research History ({historyItems.length})
            </button>
            <button
              type="button"
              onClick={() => setAiSourceMode('custom')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border ${
                aiSourceMode === 'custom'
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                  : 'bg-[#0B0D10] border-white/[0.08] text-text-secondary'
              }`}
            >
              Custom Keyword List
            </button>
          </div>

          {aiSourceMode === 'history' && (
            <select
              value={aiResearchId}
              onChange={(e) => setAiResearchId(e.target.value)}
              className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-text-primary"
            >
              {historyItems.map((h) => (
                <option key={h._id} value={h._id}>
                  {h.seedKeywords?.join(', ')} ({h.totalResultsCount} keywords)
                </option>
              ))}
            </select>
          )}

          {aiSourceMode === 'custom' && (
            <textarea
              rows={3}
              value={aiCustomInput}
              onChange={(e) => setAiCustomInput(e.target.value)}
              placeholder="Enter comma or newline separated keywords (minimum 2)"
              className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-text-primary"
            />
          )}

          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-text-secondary">
              <span>Target clusters (optional):</span>
              <input
                type="number"
                min="1"
                max="15"
                value={aiTargetCount}
                onChange={(e) => setAiTargetCount(e.target.value)}
                placeholder="Auto"
                className="w-20 bg-[#0B0D10] border border-white/[0.08] rounded-lg px-2 py-1 text-xs text-text-primary"
              />
            </div>
            <button
              type="button"
              disabled={aiRunning}
              onClick={handleRunAiPreview}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-black disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {aiRunning ? 'Grouping...' : 'Generate AI Preview'}
            </button>
          </div>

          {aiPreview && (
            <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
              {aiPreview.clusters?.map((group, idx) => (
                <div
                  key={`${group.name}-${idx}`}
                  className="p-3.5 rounded-xl bg-[#0B0D10] border border-white/[0.08] space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-text-primary">{group.name}</span>
                    {group.duplicateConflict && (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/25">
                        Matches existing: {group.duplicateConflict.name}
                      </span>
                    )}
                  </div>
                  <p className="text-emerald-400">Primary: {group.primaryKeyword}</p>
                  <p className="text-text-secondary">
                    Pillar: {group.pillarTopic?.title}
                  </p>
                  <p className="text-text-muted">
                    Secondary ({group.secondaryKeywords?.length || 0}):{' '}
                    {group.secondaryKeywords?.map((k) => k.keyword).join(', ') || 'None'}
                  </p>
                  <p className="text-text-muted">
                    Supporting Articles: {group.supportingTopics?.length || 0}
                  </p>
                </div>
              ))}
            </div>
          )}

          {aiPreview?.clusters?.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.06]">
              <label className="inline-flex items-center gap-2 text-xs text-text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={aiConfirmDuplicates}
                  onChange={(e) => setAiConfirmDuplicates(e.target.checked)}
                  className="rounded border-white/20 bg-[#0B0D10]"
                />
                <span>Also save clusters that match existing topics</span>
              </label>
              <button
                type="button"
                disabled={aiSaving}
                onClick={handleSaveAiClusters}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-black"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {aiSaving ? 'Saving...' : 'Save Clusters'}
              </button>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
};
