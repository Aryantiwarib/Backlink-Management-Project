import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  AlertCircle,
  Loader2,
  CheckCircle2,
  Lock,
  Plus,
  Trash2,
  Sliders,
  Code2
} from 'lucide-react';
import { Modal } from '../common/Modal';
import { customApiService } from '../../api/customApiService';

export const DEFAULT_CUSTOM_FIELD_MAPPINGS = {
  title: { enabled: true, targetKey: 'title' },
  contentHtml: { enabled: true, targetKey: 'content' },
  slug: { enabled: true, targetKey: 'slug' },
  excerpt: { enabled: true, targetKey: 'excerpt' },
  seoTitle: { enabled: true, targetKey: 'seoTitle' },
  metaDescription: { enabled: true, targetKey: 'metaDescription' },
  focusKeyword: { enabled: true, targetKey: 'focusKeyword' },
  featuredImageUrl: { enabled: true, targetKey: 'featuredImageUrl' },
  status: { enabled: true, targetKey: 'status' }
};

const FIELD_LABELS = [
  { key: 'title', label: 'Article Title' },
  { key: 'contentHtml', label: 'Article Content (HTML)' },
  { key: 'slug', label: 'URL Slug' },
  { key: 'excerpt', label: 'Excerpt' },
  { key: 'seoTitle', label: 'SEO Title' },
  { key: 'metaDescription', label: 'Meta Description' },
  { key: 'focusKeyword', label: 'Focus Keyword' },
  { key: 'featuredImageUrl', label: 'Featured Image URL' },
  { key: 'status', label: 'Publication Status' }
];

export const CustomApiConnectionModal = ({
  isOpen,
  mode = 'create',
  existingConnection = null,
  websites = [],
  activeWebsiteId = null,
  onClose,
  onSaved
}) => {
  const isEdit = mode === 'edit' && Boolean(existingConnection);

  const [sectionTab, setSectionTab] = useState('general'); // 'general' | 'mappings' | 'test'
  const [connectionName, setConnectionName] = useState('');
  const [websiteId, setWebsiteId] = useState('');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [updateEndpointUrl, setUpdateEndpointUrl] = useState('');
  const [createMethod, setCreateMethod] = useState('POST');
  const [updateMethod, setUpdateMethod] = useState('PUT');
  const [supportsDraftStatus, setSupportsDraftStatus] = useState(true);
  const [supportsUpdate, setSupportsUpdate] = useState(true);
  const [draftStatusValue, setDraftStatusValue] = useState('draft');
  const [publishStatusValue, setPublishStatusValue] = useState('published');

  const [authType, setAuthType] = useState('bearer');
  const [authHeaderName, setAuthHeaderName] = useState('Authorization');
  const [authSecret, setAuthSecret] = useState('');

  const [testEndpointUrl, setTestEndpointUrl] = useState('');
  const [testMethod, setTestMethod] = useState('GET');
  const [customHeaders, setCustomHeaders] = useState([]);

  const [fieldMappings, setFieldMappings] = useState(DEFAULT_CUSTOM_FIELD_MAPPINGS);
  const [articleIdPath, setArticleIdPath] = useState('id');
  const [articleUrlPath, setArticleUrlPath] = useState('url');

  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [formError, setFormError] = useState(null);

  useEffect(() => {
    if (!isOpen) {
      setAuthSecret('');
      setTestResult(null);
      setFormError(null);
      return;
    }

    setSectionTab('general');
    setTestResult(null);
    setFormError(null);

    if (isEdit && existingConnection) {
      setConnectionName(existingConnection.connectionName || '');
      setWebsiteId(existingConnection.websiteId || '');
      setEndpointUrl(existingConnection.endpointUrl || '');
      setUpdateEndpointUrl(existingConnection.updateEndpointUrl || '');
      setCreateMethod(existingConnection.createMethod || 'POST');
      setUpdateMethod(existingConnection.updateMethod || 'PUT');
      setSupportsDraftStatus(existingConnection.supportsDraftStatus !== false);
      setSupportsUpdate(existingConnection.supportsUpdate !== false);
      setDraftStatusValue(existingConnection.draftStatusValue || 'draft');
      setPublishStatusValue(existingConnection.publishStatusValue || 'published');
      setAuthType(existingConnection.authType || 'bearer');
      setAuthHeaderName(existingConnection.authHeaderName || 'Authorization');
      setAuthSecret('');
      setTestEndpointUrl(existingConnection.testConfig?.testEndpointUrl || '');
      setTestMethod(existingConnection.testConfig?.testMethod || 'GET');
      setCustomHeaders(existingConnection.testConfig?.customHeaders || []);
      setFieldMappings({
        ...DEFAULT_CUSTOM_FIELD_MAPPINGS,
        ...(existingConnection.fieldMappings || {})
      });
      setArticleIdPath(existingConnection.responseMappings?.articleIdPath || 'id');
      setArticleUrlPath(existingConnection.responseMappings?.articleUrlPath || 'url');
    } else {
      setConnectionName('');
      setWebsiteId(activeWebsiteId || '');
      setEndpointUrl('');
      setUpdateEndpointUrl('');
      setCreateMethod('POST');
      setUpdateMethod('PUT');
      setSupportsDraftStatus(true);
      setSupportsUpdate(true);
      setDraftStatusValue('draft');
      setPublishStatusValue('published');
      setAuthType('bearer');
      setAuthHeaderName('Authorization');
      setAuthSecret('');
      setTestEndpointUrl('');
      setTestMethod('GET');
      setCustomHeaders([]);
      setFieldMappings(DEFAULT_CUSTOM_FIELD_MAPPINGS);
      setArticleIdPath('id');
      setArticleUrlPath('url');
    }
  }, [isOpen, isEdit, existingConnection, activeWebsiteId]);

  const handleAuthTypeChange = (nextType) => {
    setAuthType(nextType);
    if (nextType === 'api_key' && (!authHeaderName || authHeaderName === 'Authorization')) {
      setAuthHeaderName('X-API-Key');
    } else if (nextType === 'bearer' && (!authHeaderName || authHeaderName === 'X-API-Key')) {
      setAuthHeaderName('Authorization');
    }
  };

  const handleAddHeader = () => {
    if (customHeaders.length >= 10) return;
    setCustomHeaders((prev) => [...prev, { name: '', value: '' }]);
  };

  const handleHeaderChange = (idx, key, val) => {
    setCustomHeaders((prev) => prev.map((h, i) => (i === idx ? { ...h, [key]: val } : h)));
  };

  const handleRemoveHeader = (idx) => {
    setCustomHeaders((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleFieldMappingChange = (fieldKey, prop, value) => {
    setFieldMappings((prev) => ({
      ...prev,
      [fieldKey]: {
        ...(prev[fieldKey] || DEFAULT_CUSTOM_FIELD_MAPPINGS[fieldKey]),
        [prop]: value
      }
    }));
  };

  const handleClose = () => {
    setAuthSecret('');
    setTestResult(null);
    setFormError(null);
    onClose?.();
  };

  const buildPayload = () => ({
    connectionName: connectionName.trim(),
    websiteId: websiteId || null,
    endpointUrl: endpointUrl.trim(),
    updateEndpointUrl: updateEndpointUrl.trim(),
    createMethod,
    updateMethod,
    supportsDraftStatus,
    supportsUpdate,
    draftStatusValue: draftStatusValue.trim() || 'draft',
    publishStatusValue: publishStatusValue.trim() || 'published',
    authType,
    authHeaderName: authHeaderName.trim(),
    ...(authSecret.trim() ? { authSecret: authSecret.trim() } : {}),
    testConfig: {
      testEndpointUrl: testEndpointUrl.trim(),
      testMethod,
      customHeaders: customHeaders.filter((h) => h.name.trim())
    },
    fieldMappings,
    responseMappings: {
      articleIdPath: articleIdPath.trim() || 'id',
      articleUrlPath: articleUrlPath.trim() || 'url'
    }
  });

  const handleTest = async () => {
    setFormError(null);
    setTestResult(null);
    setTesting(true);
    try {
      const base = buildPayload();
      const payload = isEdit
        ? {
            connectionId: existingConnection.id || existingConnection._id,
            ...base
          }
        : base;
      const res = await customApiService.testConnection(payload);
      setTestResult(res);
    } catch (err) {
      setFormError(err.message || 'Custom API connection test failed.');
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const payload = buildPayload();
      if (isEdit) {
        const res = await customApiService.updateConnection(
          existingConnection.id || existingConnection._id,
          payload
        );
        setAuthSecret('');
        onSaved?.(res.connection, 'updated');
      } else {
        const res = await customApiService.createConnection(payload);
        setAuthSecret('');
        onSaved?.(res.connection, 'created');
      }
      handleClose();
    } catch (err) {
      setFormError(err.message || 'Unable to save Custom API connection.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={isEdit ? 'Edit Custom API Connection' : 'Add Custom API Connection'}
      maxWidth="max-w-2xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Sub-navigation Tabs */}
        <div className="flex flex-wrap gap-2 border-b border-white/[0.06] pb-3">
          <button
            type="button"
            onClick={() => setSectionTab('general')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
              sectionTab === 'general'
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                : 'bg-[#0B0D10] border-white/10 text-text-secondary hover:text-text-primary'
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            Endpoint &amp; Auth
          </button>
          <button
            type="button"
            onClick={() => setSectionTab('mappings')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
              sectionTab === 'mappings'
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                : 'bg-[#0B0D10] border-white/10 text-text-secondary hover:text-text-primary'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            JSON Field &amp; Response Mapping
          </button>
          <button
            type="button"
            onClick={() => setSectionTab('test')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
              sectionTab === 'test'
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                : 'bg-[#0B0D10] border-white/10 text-text-secondary hover:text-text-primary'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Test Setup &amp; Custom Headers
          </button>
        </div>

        {sectionTab === 'general' && (
          <div className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1.5">
                  Connection Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Next.js Headless Blog API"
                  value={connectionName}
                  onChange={(e) => setConnectionName(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1.5">
                  Workspace Website
                </label>
                <select
                  value={websiteId}
                  onChange={(e) => setWebsiteId(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
                >
                  <option value="">Standalone (Available to any workspace)</option>
                  {websites.map((w) => (
                    <option key={w.id || w._id} value={w.id || w._id}>
                      {w.name} ({w.domain})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1.5">
                API Endpoint URL (Create Articles) *
              </label>
              <input
                type="text"
                required
                placeholder="https://api.yourdomain.com/v1/articles"
                value={endpointUrl}
                onChange={(e) => setEndpointUrl(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-text-primary font-mono focus:outline-none focus:border-emerald-500"
              />
              <p className="text-[11px] text-text-muted mt-1">
                HTTPS only. Private IPs, localhost, and internal network targets are blocked.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1.5">
                  Create HTTP Method
                </label>
                <select
                  value={createMethod}
                  onChange={(e) => setCreateMethod(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                >
                  <option value="POST">POST</option>
                  <option value="PUT">PUT</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1.5">
                  Update HTTP Method
                </label>
                <select
                  value={updateMethod}
                  onChange={(e) => setUpdateMethod(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                >
                  <option value="PUT">PUT</option>
                  <option value="PATCH">PATCH</option>
                  <option value="POST">POST</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1.5">
                  Auth Type
                </label>
                <select
                  value={authType}
                  onChange={(e) => handleAuthTypeChange(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                >
                  <option value="bearer">Bearer Token</option>
                  <option value="api_key">API Key</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1.5">
                Update Endpoint Template (Optional)
              </label>
              <input
                type="text"
                placeholder="https://api.yourdomain.com/v1/articles/{id} (blank appends /{id})"
                value={updateEndpointUrl}
                onChange={(e) => setUpdateEndpointUrl(e.target.value)}
                className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2 text-xs text-text-primary font-mono focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1.5">
                  Authentication Header Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder={authType === 'api_key' ? 'X-API-Key' : 'Authorization'}
                  value={authHeaderName}
                  onChange={(e) => setAuthHeaderName(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2 text-xs text-text-primary font-mono focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1.5">
                  {isEdit
                    ? 'New API Key / Token (Leave blank to keep stored)'
                    : authType === 'api_key'
                      ? 'API Key Value *'
                      : 'Bearer Token *'}
                </label>
                <input
                  type="password"
                  required={!isEdit}
                  autoComplete="new-password"
                  placeholder={isEdit ? '••••••••••••••••' : 'Paste API credential'}
                  value={authSecret}
                  onChange={(e) => setAuthSecret(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1">
              <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={supportsDraftStatus}
                  onChange={(e) => setSupportsDraftStatus(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span>API supports saving Draft status</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={supportsUpdate}
                  onChange={(e) => setSupportsUpdate(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span>API supports updating published articles</span>
              </label>
            </div>
          </div>
        )}

        {sectionTab === 'mappings' && (
          <div className="space-y-3.5 max-h-[55vh] overflow-y-auto pr-1">
            <div className="text-xs text-text-muted">
              Configure the exact JSON keys sent in the request body and paths read back from the
              API response (dot notation like <code className="text-emerald-400">seo.title</code> or{' '}
              <code className="text-emerald-400">data.id</code> is supported).
            </div>

            <div className="space-y-2">
              {FIELD_LABELS.map(({ key, label }) => {
                const cfg = fieldMappings[key] || DEFAULT_CUSTOM_FIELD_MAPPINGS[key];
                return (
                  <div
                    key={key}
                    className="grid grid-cols-12 items-center gap-2 p-2.5 rounded-xl bg-[#0B0D10]/70 border border-white/[0.06]"
                  >
                    <label className="col-span-5 flex items-center gap-2 text-xs text-text-primary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={cfg.enabled !== false}
                        onChange={(e) => handleFieldMappingChange(key, 'enabled', e.target.checked)}
                        className="accent-emerald-500"
                      />
                      <span>{label}</span>
                    </label>
                    <span className="col-span-1 text-center text-xs text-text-muted">→</span>
                    <input
                      type="text"
                      disabled={cfg.enabled === false}
                      value={cfg.targetKey}
                      onChange={(e) => handleFieldMappingChange(key, 'targetKey', e.target.value)}
                      className="col-span-6 bg-[#15191E] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs font-mono text-text-primary focus:outline-none focus:border-emerald-500 disabled:opacity-40"
                    />
                  </div>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-[11px] text-text-muted mb-1">
                  Draft Status Value
                </label>
                <input
                  type="text"
                  value={draftStatusValue}
                  onChange={(e) => setDraftStatusValue(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-1.5 text-xs font-mono text-text-primary"
                />
              </div>
              <div>
                <label className="block text-[11px] text-text-muted mb-1">
                  Published Status Value
                </label>
                <input
                  type="text"
                  value={publishStatusValue}
                  onChange={(e) => setPublishStatusValue(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-1.5 text-xs font-mono text-text-primary"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-white/[0.06]">
              <div>
                <label className="block text-[11px] text-text-muted mb-1">
                  Response Article ID Path
                </label>
                <input
                  type="text"
                  placeholder="id or data.id"
                  value={articleIdPath}
                  onChange={(e) => setArticleIdPath(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-1.5 text-xs font-mono text-text-primary"
                />
              </div>
              <div>
                <label className="block text-[11px] text-text-muted mb-1">
                  Response Published URL Path
                </label>
                <input
                  type="text"
                  placeholder="url or data.permalink"
                  value={articleUrlPath}
                  onChange={(e) => setArticleUrlPath(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-lg px-3 py-1.5 text-xs font-mono text-text-primary"
                />
              </div>
            </div>
          </div>
        )}

        {sectionTab === 'test' && (
          <div className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-text-secondary mb-1.5">
                  Test Endpoint URL (Optional — defaults to API Endpoint URL)
                </label>
                <input
                  type="text"
                  placeholder="https://api.yourdomain.com/v1/health"
                  value={testEndpointUrl}
                  onChange={(e) => setTestEndpointUrl(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2 text-xs text-text-primary font-mono focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1.5">
                  Test HTTP Method
                </label>
                <select
                  value={testMethod}
                  onChange={(e) => setTestMethod(e.target.value)}
                  className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3 py-2 text-xs text-text-primary focus:outline-none focus:border-emerald-500"
                >
                  <option value="GET">GET</option>
                  <option value="HEAD">HEAD</option>
                  <option value="OPTIONS">OPTIONS</option>
                  <option value="POST">POST</option>
                </select>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-text-secondary">
                  Additional Non-Secret Request Headers
                </span>
                <button
                  type="button"
                  onClick={handleAddHeader}
                  className="inline-flex items-center gap-1 text-xs text-emerald-400 hover:underline"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Header
                </button>
              </div>
              {customHeaders.map((h, idx) => (
                <div key={idx} className="grid grid-cols-11 gap-2 items-center">
                  <input
                    type="text"
                    placeholder="Header-Name"
                    value={h.name}
                    onChange={(e) => handleHeaderChange(idx, 'name', e.target.value)}
                    className="col-span-5 bg-[#0B0D10] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs font-mono text-text-primary"
                  />
                  <input
                    type="text"
                    placeholder="Value"
                    value={h.value}
                    onChange={(e) => handleHeaderChange(idx, 'value', e.target.value)}
                    className="col-span-5 bg-[#0B0D10] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-text-primary"
                  />
                  <button
                    type="button"
                    onClick={() => handleRemoveHeader(idx)}
                    className="col-span-1 p-1.5 text-text-muted hover:text-rose-400"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex items-center gap-2 text-[11px] text-text-muted">
          <Lock className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>
            Credentials are encrypted with AES-256-GCM before storage and never returned in API
            responses or logged.
          </span>
        </div>

        {formError && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 flex items-start gap-2 text-xs text-rose-300"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{formError}</span>
          </div>
        )}

        {testResult?.verified && (
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center gap-2 text-xs text-emerald-400">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              Test passed: {testResult.testedMethod} returned HTTP {testResult.httpStatus} from{' '}
              {testResult.testedUrl}.
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-white/[0.06]">
          <button
            type="button"
            onClick={handleTest}
            disabled={testing || saving || !endpointUrl.trim() || (!isEdit && !authSecret.trim())}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 text-xs font-semibold transition-colors disabled:opacity-50"
          >
            {testing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Testing Endpoint...
              </>
            ) : (
              <>
                <ShieldCheck className="w-3.5 h-3.5" />
                Test Connection
              </>
            )}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClose}
              disabled={saving || testing}
              className="px-4 py-2 rounded-xl border border-white/10 text-xs text-text-secondary hover:text-text-primary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || testing}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-black font-semibold text-xs shadow-glow-brand disabled:opacity-50"
            >
              {saving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Saving...
                </>
              ) : isEdit ? (
                'Save Changes'
              ) : (
                'Save Connection'
              )}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
};
