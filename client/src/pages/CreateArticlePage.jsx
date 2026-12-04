import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  Sparkles,
  FileText,
  Image as ImageIcon,
  CheckCircle2,
  Coins,
  RefreshCw
} from 'lucide-react';
import { articleService } from '../api/articleService';
import { keywordService } from '../api/keywordService';
import { topicClusterService } from '../api/topicClusterService';
import { useWebsite } from '../context/WebsiteContext';
import { useToast } from '../context/ToastContext';

const SOURCE_OPTIONS = [
  { id: 'scratch', label: 'Start from Scratch', desc: 'Enter your own article topic and keywords.' },
  { id: 'researched_keyword', label: 'Researched Keyword', desc: 'Pick from recent keyword research history.' },
  { id: 'saved_keyword', label: 'Saved Keyword', desc: 'Use one of your bookmarked website keywords.' },
  { id: 'topic_cluster', label: 'Topic Cluster', desc: 'Populate primary and secondary keywords from a cluster.' },
  { id: 'pillar_topic', label: 'Pillar Topic', desc: 'Use a cluster pillar topic title and target keyword.' },
  { id: 'supporting_topic', label: 'Supporting Article Idea', desc: 'Turn a planned cluster article idea into a draft.' }
];

const TONE_OPTIONS = [
  { value: 'professional', label: 'Professional' },
  { value: 'informative', label: 'Informative' },
  { value: 'conversational', label: 'Conversational' },
  { value: 'technical', label: 'Technical' },
  { value: 'friendly', label: 'Friendly' }
];

export const CreateArticlePage = () => {
  const navigate = useNavigate();
  const { websites, activeWebsite, switchActiveWebsite } = useWebsite();
  const { addToast } = useToast();

  const [step, setStep] = useState(1);
  const [selectedWebsiteId, setSelectedWebsiteId] = useState(
    activeWebsite?.id || activeWebsite?._id || ''
  );

  // Source data
  const [savedKeywords, setSavedKeywords] = useState([]);
  const [historyItems, setHistoryItems] = useState([]);
  const [researchDetails, setResearchDetails] = useState(null);
  const [clusters, setClusters] = useState([]);
  const [creditBalance, setCreditBalance] = useState(null);

  // Form state
  const [contentSource, setContentSource] = useState('scratch');
  const [sourceKeywordResearchId, setSourceKeywordResearchId] = useState('');
  const [sourceTopicClusterId, setSourceTopicClusterId] = useState('');
  const [sourceSupportingTopicId, setSourceSupportingTopicId] = useState('');

  const [title, setTitle] = useState('');
  const [primaryKeyword, setPrimaryKeyword] = useState('');
  const [secondaryKeywordsText, setSecondaryKeywordsText] = useState('');
  const [searchIntent, setSearchIntent] = useState('informational');
  const [targetAudience, setTargetAudience] = useState('');
  const [tone, setTone] = useState('informative');
  const [language, setLanguage] = useState('en');
  const [targetWordCount, setTargetWordCount] = useState(1500);
  const [additionalInstructions, setAdditionalInstructions] = useState('');
  const [articleType, setArticleType] = useState('standard');

  const [idempotencyKey] = useState(
    () => `article_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
  );
  const [generating, setGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);

  useEffect(() => {
    const activeId = activeWebsite?.id || activeWebsite?._id || '';
    if (activeId && !selectedWebsiteId) {
      setSelectedWebsiteId(activeId);
    }
  }, [activeWebsite, selectedWebsiteId]);

  const loadContextSources = useCallback(async () => {
    if (!selectedWebsiteId) return;
    try {
      const [savedRes, historyRes, clusterRes, balRes] = await Promise.all([
        keywordService.getSavedKeywords(selectedWebsiteId).catch(() => ({ keywords: [] })),
        keywordService.getHistory(selectedWebsiteId, { page: 1, limit: 15 }).catch(() => ({ history: [] })),
        topicClusterService.listClusters(selectedWebsiteId).catch(() => ({ clusters: [] })),
        articleService.getImageCreditsBalance().catch(() => null)
      ]);
      setSavedKeywords(savedRes?.keywords || []);
      setHistoryItems(historyRes?.history || []);
      setClusters(clusterRes?.clusters || []);
      if (balRes?.balance) setCreditBalance(balRes.balance);
    } catch (_) {}
  }, [selectedWebsiteId]);

  useEffect(() => {
    loadContextSources();
  }, [loadContextSources]);

  const handleLoadResearchRun = async (researchId) => {
    setSourceKeywordResearchId(researchId);
    setResearchDetails(null);
    if (!researchId || !selectedWebsiteId) return;
    try {
      const res = await keywordService.getResearchDetails(selectedWebsiteId, researchId);
      setResearchDetails(res.research || null);
    } catch (_) {}
  };

  const applyResearchedKeyword = (row) => {
    setPrimaryKeyword(row.keyword);
    if (!title) setTitle(row.keyword);
    if (row.relatedKeywords?.length > 0) {
      setSecondaryKeywordsText(row.relatedKeywords.slice(0, 6).join(', '));
    }
    if (row.searchIntent) setSearchIntent(row.searchIntent);
  };

  const applySavedKeyword = (row) => {
    setSourceKeywordResearchId(row.researchId || '');
    setPrimaryKeyword(row.keyword);
    if (!title) setTitle(row.keyword);
    if (row.relatedKeywords?.length > 0) {
      setSecondaryKeywordsText(row.relatedKeywords.slice(0, 6).join(', '));
    }
    if (row.searchIntent) setSearchIntent(row.searchIntent);
  };

  const applyCluster = (clusterId, mode) => {
    setSourceTopicClusterId(clusterId);
    setSourceSupportingTopicId('');
    const cluster = clusters.find((c) => c._id === clusterId);
    if (!cluster) return;

    setPrimaryKeyword(cluster.primaryKeyword || '');
    setSecondaryKeywordsText(
      (cluster.secondaryKeywords || []).map((k) => k.keyword).join(', ')
    );

    if (mode === 'pillar_topic') {
      setTitle(cluster.pillarTopic?.title || cluster.name);
      if (cluster.pillarTopic?.angle) {
        setAdditionalInstructions(cluster.pillarTopic.angle);
      }
    } else if (mode === 'topic_cluster') {
      setTitle(cluster.name);
    }
  };

  const applySupportingIdea = (topicId) => {
    setSourceSupportingTopicId(topicId);
    const cluster = clusters.find((c) => c._id === sourceTopicClusterId);
    const topic = (cluster?.supportingTopics || []).find((t) => String(t._id) === String(topicId));
    if (!topic) return;

    setTitle(topic.title || '');
    if (topic.targetKeyword) setPrimaryKeyword(topic.targetKeyword);
    if (topic.keywords?.length > 0) setSecondaryKeywordsText(topic.keywords.join(', '));
    if (topic.searchIntent) setSearchIntent(topic.searchIntent);
    if (topic.notes) setAdditionalInstructions(topic.notes);
  };

  const handleGenerateArticle = async () => {
    if (!selectedWebsiteId) {
      addToast('Select a website first.', 'error');
      return;
    }
    if (!title.trim() || !primaryKeyword.trim()) {
      setErrorMsg('Article title/topic and primary keyword are required.');
      setStep(3);
      return;
    }

    try {
      setGenerating(true);
      setErrorMsg(null);
      const res = await articleService.generateArticle(selectedWebsiteId, {
        title: title.trim(),
        primaryKeyword: primaryKeyword.trim(),
        secondaryKeywords: secondaryKeywordsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        searchIntent,
        targetAudience: targetAudience.trim(),
        tone,
        language,
        targetWordCount: Number(targetWordCount) || 1500,
        additionalInstructions: additionalInstructions.trim(),
        articleType,
        contentSource,
        sourceKeywordResearchId: sourceKeywordResearchId || null,
        sourceTopicClusterId: sourceTopicClusterId || null,
        sourceSupportingTopicId: sourceSupportingTopicId || null,
        idempotencyKey
      });

      addToast(
        res.deduplicated
          ? 'Opened existing article for this generation request.'
          : 'Article generated successfully!',
        'success'
      );
      navigate(`/content-studio/${res.article._id}/edit`);
    } catch (err) {
      setErrorMsg(err.message || 'Article generation failed. You can retry safely without creating duplicates.');
      addToast(err.message || 'Article generation failed.', 'error');
    } finally {
      setGenerating(false);
    }
  };

  const selectedClusterObj = clusters.find((c) => c._id === sourceTopicClusterId) || null;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link
            to="/content-studio"
            className="p-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-text-secondary hover:text-text-primary"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <h1 className="text-xl font-bold text-text-primary">Create SEO Article</h1>
            <p className="text-xs text-text-muted">Step {step} of 4</p>
          </div>
        </div>
      </div>

      {/* Step Indicator */}
      <div className="grid grid-cols-4 gap-2">
        {['1. Website', '2. Content Source', '3. Article Details', '4. Article Type'].map((label, idx) => {
          const num = idx + 1;
          const active = step === num;
          const completed = step > num;
          return (
            <button
              key={label}
              type="button"
              onClick={() => setStep(num)}
              className={`py-2.5 px-3 rounded-xl text-xs font-semibold border text-left transition-colors ${
                active
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-400'
                  : completed
                  ? 'bg-emerald-500/5 border-emerald-500/20 text-text-primary'
                  : 'surface-card text-text-muted'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-300">
          {errorMsg}
        </div>
      )}

      {/* Step 1: Select Website */}
      {step === 1 && (
        <div className="surface-card rounded-2xl p-6 space-y-4">
          <h2 className="text-base font-semibold text-text-primary flex items-center gap-2">
            <Globe className="w-4 h-4 text-emerald-400" />
            Step 1: Select Target Website
          </h2>
          {websites.length === 0 ? (
            <div className="p-6 rounded-xl bg-[#0B0D10] text-center space-y-2">
              <p className="text-xs text-text-muted">No websites registered in your account yet.</p>
              <Link to="/websites" className="text-xs font-semibold text-emerald-400 hover:underline">
                Go to Website Management
              </Link>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {websites.map((w) => {
                const wid = w.id || w._id;
                const selected = wid === selectedWebsiteId;
                return (
                  <button
                    key={wid}
                    type="button"
                    onClick={() => {
                      setSelectedWebsiteId(wid);
                      switchActiveWebsite?.(wid);
                    }}
                    className={`p-4 rounded-xl border text-left transition-all ${
                      selected
                        ? 'bg-emerald-500/10 border-emerald-500/35'
                        : 'bg-[#0B0D10] border-white/[0.08] hover:border-white/20'
                    }`}
                  >
                    <p className="font-semibold text-sm text-text-primary">{w.domain}</p>
                    <p className="text-xs text-text-muted mt-0.5">{w.name || 'Website workspace'}</p>
                  </button>
                );
              })}
            </div>
          )}
          <div className="flex justify-end pt-2">
            <button
              type="button"
              disabled={!selectedWebsiteId}
              onClick={() => setStep(2)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-40 text-xs font-semibold text-black"
            >
              Next: Content Source
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Step 2: Select Content Source */}
      {step === 2 && (
        <div className="surface-card rounded-2xl p-6 space-y-5">
          <h2 className="text-base font-semibold text-text-primary">Step 2: Choose Content Source</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {SOURCE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setContentSource(opt.id)}
                className={`p-3.5 rounded-xl border text-left transition-all ${
                  contentSource === opt.id
                    ? 'bg-emerald-500/10 border-emerald-500/35'
                    : 'bg-[#0B0D10] border-white/[0.08] hover:border-white/20'
                }`}
              >
                <p className="text-xs font-semibold text-text-primary">{opt.label}</p>
                <p className="text-[11px] text-text-muted mt-1">{opt.desc}</p>
              </button>
            ))}
          </div>

          {contentSource === 'researched_keyword' && (
            <div className="surface-elevated rounded-xl p-4 space-y-3">
              <label className="block text-xs font-medium text-text-secondary">
                Select Research History Run
              </label>
              <select
                value={sourceKeywordResearchId}
                onChange={(e) => handleLoadResearchRun(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-text-primary"
              >
                <option value="">Choose a past keyword research run ({historyItems.length})...</option>
                {historyItems.map((h) => (
                  <option key={h._id} value={h._id}>
                    {h.seedKeywords?.join(', ')} ({h.totalResultsCount} keywords)
                  </option>
                ))}
              </select>

              {researchDetails?.keywordResults?.length > 0 && (
                <div className="max-h-48 overflow-y-auto space-y-1.5">
                  {researchDetails.keywordResults.map((row) => (
                    <button
                      key={row.normalizedKeyword}
                      type="button"
                      onClick={() => applyResearchedKeyword(row)}
                      className="w-full text-left px-3 py-2 rounded-lg bg-[#0B0D10] hover:bg-emerald-500/10 border border-white/[0.06] flex items-center justify-between text-xs"
                    >
                      <span className="font-medium text-text-primary">{row.keyword}</span>
                      <span className="text-text-muted">
                        Vol: {row.searchVolume ?? '—'} • KD: {row.keywordDifficulty ?? '—'}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {contentSource === 'saved_keyword' && (
            <div className="surface-elevated rounded-xl p-4 space-y-2">
              <p className="text-xs font-medium text-text-secondary">
                Pick a Saved Keyword ({savedKeywords.length})
              </p>
              {savedKeywords.length === 0 ? (
                <p className="text-xs text-text-muted">No saved keywords for this website yet.</p>
              ) : (
                <div className="max-h-48 overflow-y-auto space-y-1.5">
                  {savedKeywords.map((row) => (
                    <button
                      key={row.normalizedKeyword}
                      type="button"
                      onClick={() => applySavedKeyword(row)}
                      className="w-full text-left px-3 py-2 rounded-lg bg-[#0B0D10] hover:bg-emerald-500/10 border border-white/[0.06] flex items-center justify-between text-xs"
                    >
                      <span className="font-medium text-text-primary">{row.keyword}</span>
                      <span className="text-text-muted">Vol: {row.searchVolume ?? '—'}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {['topic_cluster', 'pillar_topic', 'supporting_topic'].includes(contentSource) && (
            <div className="surface-elevated rounded-xl p-4 space-y-3">
              <label className="block text-xs font-medium text-text-secondary">
                Select Topic Cluster ({clusters.length})
              </label>
              <select
                value={sourceTopicClusterId}
                onChange={(e) => applyCluster(e.target.value, contentSource)}
                className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-text-primary"
              >
                <option value="">Choose a topic cluster...</option>
                {clusters.map((c) => (
                  <option key={c._id} value={c._id}>
                    {c.name} (Primary: {c.primaryKeyword})
                  </option>
                ))}
              </select>

              {contentSource === 'supporting_topic' && selectedClusterObj && (
                <div>
                  <label className="block text-xs font-medium text-text-secondary mb-1">
                    Select Supporting Article Idea
                  </label>
                  <select
                    value={sourceSupportingTopicId}
                    onChange={(e) => applySupportingIdea(e.target.value)}
                    className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3 py-2 text-xs text-text-primary"
                  >
                    <option value="">Choose supporting article idea...</option>
                    {(selectedClusterObj.supportingTopics || []).map((t) => (
                      <option key={t._id} value={t._id}>
                        {t.title} ({t.targetKeyword || 'no target keyword'})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          <div className="flex justify-between pt-2">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="px-4 py-2 rounded-xl bg-white/[0.05] text-xs font-semibold text-text-secondary"
            >
              Back
            </button>
            <button
              type="button"
              onClick={() => setStep(3)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold text-black"
            >
              Next: Article Details
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Step 3: Article Details */}
      {step === 3 && (
        <div className="surface-card rounded-2xl p-6 space-y-4">
          <h2 className="text-base font-semibold text-text-primary">Step 3: Article Brief & Details</h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-text-secondary mb-1">
                Article Title or Topic *
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Complete Guide to Technical SEO Audits for SaaS"
                className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3.5 py-2.5 text-sm text-text-primary"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1">
                Primary Keyword *
              </label>
              <input
                type="text"
                required
                value={primaryKeyword}
                onChange={(e) => setPrimaryKeyword(e.target.value)}
                placeholder="e.g. technical seo audit"
                className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3.5 py-2.5 text-sm text-text-primary"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1">
                Search Intent
              </label>
              <select
                value={searchIntent}
                onChange={(e) => setSearchIntent(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3.5 py-2.5 text-sm text-text-primary"
              >
                <option value="informational">Informational</option>
                <option value="commercial">Commercial</option>
                <option value="transactional">Transactional</option>
                <option value="navigational">Navigational</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-text-secondary mb-1">
                Secondary Keywords (comma separated)
              </label>
              <input
                type="text"
                value={secondaryKeywordsText}
                onChange={(e) => setSecondaryKeywordsText(e.target.value)}
                placeholder="crawl budget, core web vitals, canonical tags"
                className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3.5 py-2.5 text-sm text-text-primary"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1">
                Target Audience
              </label>
              <input
                type="text"
                value={targetAudience}
                onChange={(e) => setTargetAudience(e.target.value)}
                placeholder="e.g. B2B SaaS growth marketers"
                className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3.5 py-2.5 text-sm text-text-primary"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1">Writing Tone</label>
              <select
                value={tone}
                onChange={(e) => setTone(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3.5 py-2.5 text-sm text-text-primary"
              >
                {TONE_OPTIONS.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1">Language</label>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3.5 py-2.5 text-sm text-text-primary"
              >
                <option value="en">English (en)</option>
                <option value="es">Spanish (es)</option>
                <option value="fr">French (fr)</option>
                <option value="de">German (de)</option>
                <option value="hi">Hindi (hi)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1">
                Target Word Count
              </label>
              <input
                type="number"
                min="300"
                max="8000"
                step="100"
                value={targetWordCount}
                onChange={(e) => setTargetWordCount(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3.5 py-2.5 text-sm text-text-primary"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-text-secondary mb-1">
                Additional Instructions (optional)
              </label>
              <textarea
                rows={3}
                value={additionalInstructions}
                onChange={(e) => setAdditionalInstructions(e.target.value)}
                placeholder="Specific subtopics, examples to cover, or points to emphasize..."
                className="w-full bg-[#0B0D10] border border-white/[0.08] rounded-xl px-3.5 py-2.5 text-xs text-text-primary"
              />
            </div>
          </div>

          <div className="flex justify-between pt-2">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="px-4 py-2 rounded-xl bg-white/[0.05] text-xs font-semibold text-text-secondary"
            >
              Back
            </button>
            <button
              type="button"
              disabled={!title.trim() || !primaryKeyword.trim()}
              onClick={() => setStep(4)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-40 text-xs font-semibold text-black"
            >
              Next: Article Type
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Step 4: Select Article Type & Generate */}
      {step === 4 && (
        <div className="surface-card rounded-2xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-text-primary">Step 4: Choose Article Type</h2>
            {creditBalance && (
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-xl bg-[#0B0D10] border border-white/[0.08] text-xs text-text-secondary">
                <Coins className="w-3.5 h-3.5 text-emerald-400" />
                <span>
                  Available Image Credits: <strong className="text-text-primary">{creditBalance.totalRemaining}</strong>{' '}
                  (Included: {creditBalance.included?.remaining ?? 0}, Purchased: {creditBalance.purchased?.remaining ?? 0})
                </span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <button
              type="button"
              onClick={() => setArticleType('standard')}
              className={`p-5 rounded-2xl border text-left transition-all ${
                articleType === 'standard'
                  ? 'bg-emerald-500/10 border-emerald-500/40'
                  : 'bg-[#0B0D10] border-white/[0.08] hover:border-white/20'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-2 font-semibold text-sm text-text-primary">
                  <FileText className="w-4 h-4 text-emerald-400" />
                  Standard Article
                </span>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/[0.06] text-text-secondary">
                  0 Image Credits
                </span>
              </div>
              <p className="text-xs text-text-secondary mt-2">
                Generates structured article text, metadata, FAQs, and quality validation. Consumes article generation only and uses zero image credits.
              </p>
            </button>

            <button
              type="button"
              onClick={() => setArticleType('visual')}
              className={`p-5 rounded-2xl border text-left transition-all ${
                articleType === 'visual'
                  ? 'bg-emerald-500/10 border-emerald-500/40'
                  : 'bg-[#0B0D10] border-white/[0.08] hover:border-white/20'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-2 font-semibold text-sm text-text-primary">
                  <ImageIcon className="w-4 h-4 text-emerald-400" />
                  Visual Article
                </span>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/25">
                  1 Credit / Image
                </span>
              </div>
              <p className="text-xs text-text-secondary mt-2">
                Generates structured article text first, then lets you choose a featured image and optional section images (`featured_sections`) with explicit credit confirmation before generating images.
              </p>
            </button>
          </div>

          <div className="p-4 rounded-xl bg-[#0B0D10] border border-white/[0.07] text-xs text-text-secondary space-y-1">
            <p>
              <strong>Title:</strong> {title} • <strong>Primary Keyword:</strong> {primaryKeyword}
            </p>
            <p>
              <strong>Tone:</strong> {tone} • <strong>Target Words:</strong> ~{targetWordCount} •{' '}
              <strong>Type:</strong> {articleType === 'visual' ? 'Visual Article' : 'Standard Article'}
            </p>
          </div>

          <div className="flex justify-between pt-2">
            <button
              type="button"
              onClick={() => setStep(3)}
              className="px-4 py-2 rounded-xl bg-white/[0.05] text-xs font-semibold text-text-secondary"
            >
              Back
            </button>
            <button
              type="button"
              disabled={generating}
              onClick={handleGenerateArticle}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-xs font-semibold text-black"
            >
              {generating ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  Generating Structured Article...
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  Generate Article Text
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
