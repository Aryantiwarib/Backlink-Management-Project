import { searchConsoleService } from '../services/seo/searchConsoleService.js';
import {
  ensureSessionOAuthBinding,
  sanitizeReturnTo,
  verifyAndConsumeOAuthState,
  extractVerifiedReturnTo
} from '../services/oauthStateService.js';

export async function getStatus(req, res, next) {
  try {
    const userId = req.user._id;
    const websiteId = req.query.websiteId ? String(req.query.websiteId) : null;
    const status = await searchConsoleService.getStatus(userId, websiteId);
    return res.json({ success: true, ...status });
  } catch (err) {
    next(err);
  }
}

export async function getGoogleAuthUrl(req, res, next) {
  try {
    const userId = req.user._id;
    const { returnTo, websiteId } = req.query;
    const sessionBindingHash = ensureSessionOAuthBinding(req, 'gsc_connect');
    const authUrl = await searchConsoleService.generateAuthUrl(
      userId,
      sanitizeReturnTo(returnTo, '/analytics?tab=search-console'),
      {
        sessionBindingHash,
        websiteId: websiteId ? String(websiteId) : null
      }
    );
    return res.json({ success: true, authUrl });
  } catch (err) {
    next(err);
  }
}

export async function handleGoogleCallback(req, res) {
  const frontendUrl = (
    process.env.CLIENT_URL?.trim() ||
    process.env.FRONTEND_URL?.trim() ||
    process.env.VITE_CLIENT_URL?.trim() ||
    'http://localhost:5173'
  ).replace(/\/+$/, '');

  const { code, state, error } = req.query;
  let returnTo = extractVerifiedReturnTo(state, 'gsc_state', '/analytics?tab=search-console');

  try {
    if (error) {
      console.error('[SearchConsoleController] Google auth error:', String(error));
      const targetUrl = new URL(`${frontendUrl}${returnTo}`);
      targetUrl.searchParams.set('gsc_error', String(error));
      return res.redirect(targetUrl.toString());
    }

    if (!code) {
      const targetUrl = new URL(`${frontendUrl}${returnTo}`);
      targetUrl.searchParams.set('gsc_error', 'No authorization code received from Google');
      return res.redirect(targetUrl.toString());
    }

    if (!state) {
      return res.redirect(`${frontendUrl}/analytics?tab=search-console&gsc_error=invalid_oauth_state`);
    }

    const verifiedState = await verifyAndConsumeOAuthState({
      stateToken: String(state),
      expectedKind: 'gsc_state',
      req,
      bindingPurpose: 'gsc_connect',
      authenticatedUserId: req.user?._id?.toString() || null,
      requireSessionBinding: Boolean(req?.session)
    });

    returnTo = sanitizeReturnTo(verifiedState.returnTo, '/analytics?tab=search-console');
    if (!verifiedState.userId) {
      return res.redirect(`${frontendUrl}/login?error=Session+expired`);
    }

    await searchConsoleService.handleOAuthCallback(String(code), verifiedState.userId);

    const targetUrl = new URL(`${frontendUrl}${returnTo}`);
    targetUrl.searchParams.set('gsc_connected', 'true');
    return res.redirect(targetUrl.toString());
  } catch (err) {
    console.error('[SearchConsoleController] OAuth callback error:', err.message);
    const targetUrl = new URL(`${frontendUrl}${returnTo}`);
    targetUrl.searchParams.set('gsc_error', err.message || 'Search Console connection failed');
    return res.redirect(targetUrl.toString());
  }
}

export async function disconnectAccount(req, res, next) {
  try {
    const result = await searchConsoleService.disconnectAccount(req.user._id);
    return res.json({
      success: true,
      message: 'Google Search Console account disconnected.',
      ...result
    });
  } catch (err) {
    next(err);
  }
}

export async function listProperties(req, res, next) {
  try {
    const data = await searchConsoleService.listProperties(req.user._id, req.params.websiteId);
    return res.json({ success: true, ...data });
  } catch (err) {
    next(err);
  }
}

export async function selectProperty(req, res, next) {
  try {
    const { siteUrl } = req.body || {};
    const data = await searchConsoleService.selectProperty(req.user._id, req.params.websiteId, siteUrl);
    return res.json({
      success: true,
      message: 'Search Console property linked to website.',
      ...data
    });
  } catch (err) {
    next(err);
  }
}

export async function disconnectProperty(req, res, next) {
  try {
    const data = await searchConsoleService.disconnectProperty(req.user._id, req.params.websiteId);
    return res.json({
      success: true,
      message: 'Search Console property unlinked from website.',
      ...data
    });
  } catch (err) {
    next(err);
  }
}

export async function getSearchAnalytics(req, res, next) {
  try {
    const { range, startDate, endDate, refresh, rowLimit } = req.query;
    const data = await searchConsoleService.getSearchAnalytics(req.user._id, req.params.websiteId, {
      range,
      startDate,
      endDate,
      refresh: refresh === 'true' || refresh === '1',
      rowLimit
    });
    return res.json({ success: true, ...data });
  } catch (err) {
    next(err);
  }
}
