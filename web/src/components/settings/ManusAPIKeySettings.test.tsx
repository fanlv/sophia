import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProxyMode } from '../../api/aiProviderProxy';
import { setAuthPrincipal, type AuthPrincipal } from '../../auth';
import type { RequestConfirmation } from '../../contexts/Confirmation';
import { ManusAPIKeySettings } from './AIProviderInstallSettings';
import { ProxyRoutingSettings } from './AIProviderProxySettings';

const requestConfirmation = vi.hoisted(() => vi.fn<RequestConfirmation>());
vi.mock('../../contexts/Confirmation', () => ({ useConfirmation: () => requestConfirmation }));

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
}

function requestPath(input: RequestInfo | URL): string {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.startsWith('http')) return url;
  const { pathname, search } = new URL(url);
  return pathname + search;
}

const adminPrincipal: AuthPrincipal = {
  user: {
    id: 'u1',
    username: 'admin',
    displayName: 'Admin',
    roleIds: ['admin'],
    status: 'active',
    mustChangePassword: false,
    version: 1,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  permissions: ['ai-provider.read', 'ai-provider.manage', 'config.read', 'config.write', 'system.manage'],
  csrfToken: 'test-csrf',
};

const catalog = {
  code: 0,
  aiProviders: [
    { ai_provider_id: 'manus', display_name: 'Manus', installed: true, lifecycle: 'active' },
    { ai_provider_id: 'copilot', display_name: 'Copilot', installed: false, lifecycle: 'active' },
  ],
};
const account = {
  code: 0,
  accounts: [],
  revision: 2,
  current: { email: 'user@example.com', status: 'connected' },
  configured: false,
  session_jwt_configured: true,
  session_jwt_expires_at: Math.floor(Date.now() / 1000) + 86400 * 30,
};
const routing = '/api/v1/system/ai-provider-proxy/routing';
const usageRoute = /用量与额度|Usage and quota/i;
const modelRoute = /模型执行|Model execution/i;

describe('Manus proxy configuration', () => {
  beforeEach(() => {
    setAuthPrincipal(adminPrincipal);
    requestConfirmation.mockReset();
  });

  afterEach(() => {
    setAuthPrincipal(null);
    vi.restoreAllMocks();
  });

  it('sets the proxy for Manus usage in Proxy configuration and loads usage', async () => {
    const user = userEvent.setup();
    let usageMode: ProxyMode = 'direct';
    const savedBodies: unknown[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = requestPath(input);
      if (path === '/api/v1/ai-provider/manus/account') return jsonResponse(account);
      if (path === '/api/v1/ai-provider/catalog') return jsonResponse(catalog);
      if (path === routing) return jsonResponse({ code: 0, routes: [] });
      if (path === routing + '?provider=manus') {
        if (init?.method === 'PUT') {
          const body = JSON.parse(String(init.body)) as { purpose: string; mode: ProxyMode };
          savedBodies.push(body);
          usageMode = body.mode;
        }
        return jsonResponse({ code: 0, routes: [
          { purpose: 'model', mode: 'direct' },
          { purpose: 'usage', mode: usageMode },
        ] });
      }
      if (path === '/api/v1/ai-provider/manus/account/usage') {
        if (usageMode === 'direct') {
          return jsonResponse({ error: 'Manus internal cost returned HTTP 409' }, { status: 500 });
        }
        return jsonResponse({
          code: 0,
          identity: { email: 'user@example.com' },
          windows: [],
          manus: {
            user_id: '100000000000000001',
            internal_cost: {
              month: '2026-04',
              day_cost_usd: 12.5,
              week_cost_usd: 48.25,
              month_cost_usd: 199.75,
            },
          },
        });
      }
      throw new Error('Unexpected request: ' + path);
    });

    const { rerender } = render(<ManusAPIKeySettings />);
    const viewUsage = /查看用量|View usage/i;
    await user.click((await screen.findAllByRole('button', { name: viewUsage }))[0]);
    expect(await screen.findByText(/HTTP 409/)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

    rerender(<ProxyRoutingSettings />);
    expect(await screen.findByRole('option', { name: 'Manus' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Copilot' })).not.toBeInTheDocument();
    const checkbox = await screen.findByRole('checkbox', { name: usageRoute });
    expect(checkbox).not.toBeChecked();
    await user.click(checkbox);
    await waitFor(() => expect(checkbox).toBeChecked());
    expect(savedBodies).toEqual([{ purpose: 'usage', mode: 'sophia' }]);
    expect(screen.getByRole('checkbox', { name: modelRoute })).not.toBeChecked();

    rerender(<ManusAPIKeySettings />);
    await user.click((await screen.findAllByRole('button', { name: viewUsage }))[0]);
    expect(await screen.findByText(/\$12\.50/)).toBeInTheDocument();
    expect(screen.getByText(/\$199\.75/)).toBeInTheDocument();
  });

  it('allows switching the usage route in either direction while the proxy is stopped', async () => {
    const user = userEvent.setup();
    let mode: ProxyMode = 'direct';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = requestPath(input);
      if (path === '/api/v1/ai-provider/catalog') return jsonResponse(catalog);
      if (path === routing) return jsonResponse({ code: 0, routes: [] });
      if (path === routing + '?provider=manus') {
        if (init?.method === 'PUT') {
          mode = (JSON.parse(String(init.body)) as { mode: ProxyMode }).mode;
        }
        return jsonResponse({ code: 0, routes: [{
          purpose: 'usage', mode,
          error: mode === 'sophia' ? 'Sophia proxy is unavailable (disabled)' : undefined,
        }] });
      }
      throw new Error('Unexpected request: ' + path);
    });

    render(<ProxyRoutingSettings />);
    const checkbox = await screen.findByRole('checkbox', { name: usageRoute });
    expect(checkbox).not.toBeChecked();

    await user.click(checkbox);
    expect(await screen.findByRole('alert')).toHaveTextContent('Sophia proxy is unavailable');
    expect(checkbox).toBeChecked();

    await user.click(checkbox);
    await waitFor(() => expect(checkbox).not.toBeChecked());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('scopes the route and account requests to the selected remote execution environment', async () => {
    const requestedPaths: string[] = [];
    const base = '/api/v1/execution-environments/env-remote';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = requestPath(input);
      requestedPaths.push(path);
      if (path === base + '/ai-provider/catalog') return jsonResponse(catalog);
      if (path === base + '/ai-provider/manus/account') return jsonResponse(account);
      if (path === base + '/proxy/routing') return jsonResponse({ code: 0, routes: [] });
      if (path === base + '/proxy/routing?provider=manus') {
        return jsonResponse({ code: 0, routes: [{ purpose: 'usage', mode: 'sophia' }] });
      }
      throw new Error('Unexpected request: ' + path);
    });

    const { rerender } = render(<ProxyRoutingSettings environmentId="env-remote" />);
    expect(await screen.findByRole('checkbox', { name: usageRoute })).toBeChecked();
    expect(requestedPaths).toContain(base + '/proxy/routing?provider=manus');

    rerender(<ManusAPIKeySettings environmentId="env-remote" />);
    await waitFor(() => expect(requestedPaths).toContain(base + '/ai-provider/manus/account'));
    expect(requestedPaths.every(path => path.startsWith(base + '/'))).toBe(true);
  });

  it('shows persisted Manus models, broadcasts catalog refresh on fetch, and preserves cache on error', async () => {
    const user = userEvent.setup();
    let failNextFetch = false;
    const catalogChanged = vi.fn();
    window.addEventListener('quartet:ai-provider-catalog-changed', catalogChanged);

    try {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const path = requestPath(input);
        if (path === '/api/v1/ai-provider/manus/account') {
          return jsonResponse({
            ...account,
            manus_models_checked_at: Date.UTC(2026, 3, 15, 8, 30),
            manus_models: [
              { id: 'claude-sonnet-4-6', display_name: 'Claude Sonnet 4.6', coding_tier: 'S+', context_tokens: 200000 },
            ],
          });
        }
        if (path === '/api/v1/ai-provider/manus/account/models') {
          if (failNextFetch) {
            return jsonResponse({ error: 'Manus model list returned HTTP 401' }, { status: 500 });
          }
          return jsonResponse({
            code: 0,
            checked_at: Date.UTC(2026, 3, 16, 9, 0),
            models: [
              { id: 'claude-sonnet-4-6', display_name: 'Claude Sonnet 4.6' },
              { id: 'gpt-5.4', display_name: 'GPT-5.4' },
            ],
          });
        }
        throw new Error('Unexpected request: ' + path);
      });

      render(<ManusAPIKeySettings />);
      expect(await screen.findByText('Claude Sonnet 4.6')).toBeInTheDocument();
      expect(screen.getByText('claude-sonnet-4-6')).toBeInTheDocument();

      const fetchButton = screen.getByRole('button', { name: /获取模型列表|Fetch models/i });
      await user.click(fetchButton);
      expect(await screen.findByText('GPT-5.4')).toBeInTheDocument();
      expect(catalogChanged).toHaveBeenCalledTimes(1);

      failNextFetch = true;
      await user.click(fetchButton);
      expect(await screen.findByText(/HTTP 401/)).toBeInTheDocument();
      expect(screen.getByText('GPT-5.4')).toBeInTheDocument();
    } finally {
      window.removeEventListener('quartet:ai-provider-catalog-changed', catalogChanged);
    }
  });
});
