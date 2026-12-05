import React, { useState, useEffect } from 'react';
import {
  KeyRound,
  ShieldCheck,
  AlertCircle,
  Loader2,
  CheckCircle2,
  Globe,
  UserCheck,
  Lock
} from 'lucide-react';
import { Modal } from '../common/Modal';
import { wordpressService } from '../../api/wordpressService';

export const WordPressConnectionModal = ({
  isOpen,
  mode = 'create', // 'create' | 'edit'
  existingConnection = null,
  websites = [],
  activeWebsiteId = null,
  onClose,
  onSaved
}) => {
  const isEdit = mode === 'edit' && Boolean(existingConnection);

  const [connectionName, setConnectionName] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [wordpressUsername, setWordpressUsername] = useState('');
  const [applicationPassword, setApplicationPassword] = useState('');
  const [linkedWebsiteId, setLinkedWebsiteId] = useState('');

  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [formError, setFormError] = useState(null);

  useEffect(() => {
    if (!isOpen) {
      setApplicationPassword('');
      setTestResult(null);
      setFormError(null);
      return;
    }

    if (isEdit && existingConnection) {
      setConnectionName(existingConnection.connectionName || '');
      setWebsiteUrl(existingConnection.websiteUrl || '');
      setWordpressUsername(existingConnection.wordpressUsername || '');
      setLinkedWebsiteId(existingConnection.websiteId || '');
      setApplicationPassword('');
      setTestResult(null);
      setFormError(null);
    } else {
      setConnectionName('');
      setWebsiteUrl('');
      setWordpressUsername('');
      setApplicationPassword('');
      setLinkedWebsiteId(activeWebsiteId || '');
      setTestResult(null);
      setFormError(null);
    }
  }, [isOpen, isEdit, existingConnection, activeWebsiteId]);

  const handleClose = () => {
    setApplicationPassword('');
    setTestResult(null);
    setFormError(null);
    onClose?.();
  };

  const handleTest = async () => {
    setFormError(null);
    setTestResult(null);
    setTesting(true);

    try {
      const payload = isEdit
        ? {
            connectionId: existingConnection.id || existingConnection._id,
            websiteUrl: websiteUrl.trim(),
            wordpressUsername: wordpressUsername.trim(),
            ...(applicationPassword.trim()
              ? { applicationPassword: applicationPassword.trim() }
              : {})
          }
        : {
            websiteUrl: websiteUrl.trim(),
            wordpressUsername: wordpressUsername.trim(),
            applicationPassword: applicationPassword.trim()
          };

      const res = await wordpressService.testConnection(payload);
      setTestResult(res);
    } catch (err) {
      setFormError(err.message || 'WordPress connection verification failed.');
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);

    try {
      if (isEdit) {
        const updates = {
          connectionName: connectionName.trim(),
          websiteId: linkedWebsiteId || null,
          websiteUrl: websiteUrl.trim(),
          wordpressUsername: wordpressUsername.trim(),
          runTest: Boolean(applicationPassword.trim())
        };
        if (applicationPassword.trim()) {
          updates.applicationPassword = applicationPassword.trim();
        }
        const res = await wordpressService.updateConnection(
          existingConnection.id || existingConnection._id,
          updates
        );
        setApplicationPassword('');
        onSaved?.(res.connection, 'updated');
      } else {
        const res = await wordpressService.createConnection({
          connectionName: connectionName.trim(),
          websiteId: linkedWebsiteId || null,
          websiteUrl: websiteUrl.trim(),
          wordpressUsername: wordpressUsername.trim(),
          applicationPassword: applicationPassword.trim(),
          runTest: true
        });
        setApplicationPassword('');
        onSaved?.(res.connection, 'created');
      }
      handleClose();
    } catch (err) {
      setFormError(err.message || 'Unable to save WordPress connection.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={isEdit ? 'Edit WordPress Connection' : 'Connect WordPress Website'}
      size="lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Application Password Security Guide */}
        <div className="p-3.5 rounded-xl bg-emerald-500/[0.06] border border-emerald-500/20 space-y-2 text-xs">
          <div className="flex items-center gap-2 font-semibold text-emerald-400">
            <KeyRound className="w-4 h-4 shrink-0" />
            <span>How to generate a WordPress Application Password</span>
          </div>
          <ol className="list-decimal pl-4 space-y-1 text-text-secondary">
            <li>Log in to your WordPress Admin dashboard and open Users → Profile.</li>
            <li>Scroll to the Application Passwords section near the bottom of your profile page.</li>
            <li>Enter a label such as LINKORA Content Studio and click Add New Application Password.</li>
            <li>Paste that generated token below. Do not enter your main WordPress login password.</li>
          </ol>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1.5">
              WordPress Website URL *
            </label>
            <input
              type="text"
              required
              placeholder="https://yourdomain.com"
              value={websiteUrl}
              onChange={(e) => setWebsiteUrl(e.target.value)}
              className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
            />
            <p className="text-[11px] text-text-muted mt-1">
              HTTPS is enforced. Subdirectory installs (e.g. /blog) are supported.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1.5">
              Connection Name (Optional)
            </label>
            <input
              type="text"
              placeholder="e.g. Main Company Blog"
              value={connectionName}
              onChange={(e) => setConnectionName(e.target.value)}
              className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1.5">
              WordPress Username *
            </label>
            <input
              type="text"
              required
              autoComplete="off"
              placeholder="wp_admin"
              value={wordpressUsername}
              onChange={(e) => setWordpressUsername(e.target.value)}
              className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1.5">
              {isEdit ? 'New Application Password (Leave blank to keep stored)' : 'Application Password *'}
            </label>
            <input
              type="password"
              required={!isEdit}
              autoComplete="new-password"
              placeholder={isEdit ? '••••••••••••••••' : 'xxxx xxxx xxxx xxxx xxxx xxxx'}
              value={applicationPassword}
              onChange={(e) => setApplicationPassword(e.target.value)}
              className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        {websites.length > 0 && (
          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1.5">
              Link to LINKORA Website Workspace (Optional)
            </label>
            <select
              value={linkedWebsiteId}
              onChange={(e) => setLinkedWebsiteId(e.target.value)}
              className="w-full bg-[#0B0D10] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-text-primary focus:outline-none focus:border-emerald-500"
            >
              <option value="">Standalone (Not linked to a workspace website)</option>
              {websites.map((w) => (
                <option key={w.id || w._id} value={w.id || w._id}>
                  {w.name} ({w.domain})
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Encrypted Storage Security Note */}
        <div className="flex items-center gap-2 text-[11px] text-text-muted">
          <Lock className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>
            Application Passwords are encrypted server-side (AES-256-GCM) and never returned in API
            responses or saved in browser storage.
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

        {testResult?.verified && testResult?.siteMetadata && (
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-2 text-xs">
            <div className="flex items-center gap-2 font-semibold text-emerald-400">
              <CheckCircle2 className="w-4 h-4" />
              <span>Connection verified via WordPress REST API</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-text-secondary">
              <div className="flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>
                  Site: <strong className="text-text-primary">{testResult.siteMetadata.siteName}</strong>
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <UserCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>
                  WP User:{' '}
                  <strong className="text-text-primary">
                    {testResult.siteMetadata.authenticatedUser?.name ||
                      testResult.siteMetadata.authenticatedUser?.username}
                  </strong>
                </span>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {testResult.siteMetadata.publishingCapabilities?.canPublishPosts && (
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[11px]">
                  Publish Posts
                </span>
              )}
              {testResult.siteMetadata.publishingCapabilities?.canEditPosts && (
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[11px]">
                  Edit Posts
                </span>
              )}
              {testResult.siteMetadata.publishingCapabilities?.canUploadFiles && (
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[11px]">
                  Upload Media
                </span>
              )}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-white/[0.06]">
          <button
            type="button"
            onClick={handleTest}
            disabled={testing || saving || !websiteUrl.trim() || !wordpressUsername.trim() || (!isEdit && !applicationPassword.trim())}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 text-xs font-semibold transition-colors disabled:opacity-50"
          >
            {testing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Testing Connection...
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
                  {isEdit ? 'Saving...' : 'Connecting...'}
                </>
              ) : isEdit ? (
                'Save Changes'
              ) : (
                'Connect & Verify Site'
              )}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
};
