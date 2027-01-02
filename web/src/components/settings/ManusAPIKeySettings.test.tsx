import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAuthPrincipal, type AuthPrincipal } from '../../auth';
import type { RequestConfirmation } from '../../contexts/Confirmation';
import { ManusAPIKeySettings } from './AIProviderInstallSettings';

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
  return url.startsWith('http') ? `${new URL(url).pathname}${new URL(url).search}` : url;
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
  permissions: ['ai-provider.manage', 'config.read', 'config.write'],
  csrfToken: 'test-csrf',
};

describe('ManusAPIKeySettings Sophia proxy checkbox', () => {
  beforeEach(() => {
    setAuthPrincipal(adminPrincipal);
    requestConfirmation.mockReset();
  });

  afterEach(() => {
    setAuthPrincipal(null);
    vi.restoreAllMocks();
  });

  it('checks Use Sophia proxy, clears prior 409 usage error, and loads usage through proxy', async () => {
    const user = userEvent.setup();
    let proxyBound = false;
    const savedBodies: Array<{ path: string; body: unknown }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = requestPath(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (path === '/api/v1/ai-provider/manus/account' && method === 'GET') {
        return jsonResponse({
          code: 0,
          accounts: [],
          revision: 2,
          current: { email: 'user@example.com', status: 'connected' },
          configured: false,
          session_jwt_configured: true,
          session_jwt_expires_at: Math.floor(Date.now() / 1000) + 86400 * 30,
        });
      }
      if (path === '/api/v1/config/settings/ai-provider/manus/proxy' && method === 'GET') {
        return jsonResponse({
          code: 0,
          status: 'ready',
          enabled: true,
          address: 'http://127.0.0.1:17890',
          node_name: 'Japan 01',
          bound: proxyBound,
          bypass_all: false,
        });
      }
      if (path === '/api/v1/config/settings/ai-provider/manus/proxy' && method === 'PUT') {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { bound: boolean };
        savedBodies.push({ path, body: parsed });
        proxyBound = parsed.bound;
        return jsonResponse({ code: 0, version: 3, changed: true });
      }
      if (path === '/api/v1/ai-provider/manus/account/usage' && method === 'GET') {
        if (!proxyBound) {
          return jsonResponse(
            { error: 'Manus internal cost returned HTTP 409' },
            { status: 500 },
          );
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
      throw new Error(`Unexpected request: ${method} ${path}`);
    });

    render(<ManusAPIKeySettings />);

    const checkbox = await screen.findByRole('checkbox');
    await waitFor(() => expect(checkbox).not.toBeDisabled());
    expect(checkbox).not.toBeChecked();

    // First click View usage without proxy -> shows 409 error
    const viewUsageButtons = await screen.findAllByRole('button', { name: /查看用量|View usage/i });
    await user.click(viewUsageButtons[0]);
    expect(await screen.findByText(/HTTP 409/)).toBeInTheDocument();

    // Check Use Sophia proxy -> saves binding, shows proxy address, clears prior 409 error
    await user.click(checkbox);
    await waitFor(() => expect(checkbox).toBeChecked());
    expect(savedBodies).toEqual([
      { path: '/api/v1/config/settings/ai-provider/manus/proxy', body: { bound: true } },
    ]);
    expect(await screen.findByText(/http_proxy=http:\/\/127\.0\.0\.1:17890/)).toBeInTheDocument();
    expect(screen.queryByText(/HTTP 409/)).not.toBeInTheDocument();

    // Click View usage again -> succeeds via proxy and renders spend
    await user.click(screen.getAllByRole('button', { name: /查看用量|View usage/i })[0]);
    expect(await screen.findByText(/\$12\.50/)).toBeInTheDocument();
    expect(screen.getByText(/\$199\.75/)).toBeInTheDocument();
  });

  it('disables checkbox when Sophia proxy is not ready, but allows unchecking when already bound', async () => {
    const user = userEvent.setup();
    let proxyBound = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = requestPath(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (path === '/api/v1/ai-provider/manus/account' && method === 'GET') {
        return jsonResponse({
          code: 0,
          accounts: [],
          revision: 1,
          current: {},
          configured: false,
          session_jwt_configured: false,
        });
      }
      if (path === '/api/v1/config/settings/ai-provider/manus/proxy' && method === 'GET') {
        return jsonResponse({
          code: 0,
          status: 'disabled',
          enabled: false,
          bound: proxyBound,
          bypass_all: false,
        });
      }
      if (path === '/api/v1/config/settings/ai-provider/manus/proxy' && method === 'PUT') {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { bound: boolean };
        proxyBound = parsed.bound;
        return jsonResponse({ code: 0, version: 2, changed: true });
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });

    const { unmount } = render(<ManusAPIKeySettings />);
    const disabledBox = await screen.findByRole('checkbox');
    await waitFor(() => expect(screen.getByText(/启用 Sophia 代理|Start the Sophia proxy/i)).toBeInTheDocument());
    expect(disabledBox).toBeDisabled();
    expect(disabledBox).not.toBeChecked();
    unmount();

    // When already bound while proxy is stopped, user can still uncheck
    proxyBound = true;
    render(<ManusAPIKeySettings />);
    const boundBox = await screen.findByRole('checkbox');
    await waitFor(() => expect(boundBox).toBeChecked());
    expect(boundBox).not.toBeDisabled();

    await user.click(boundBox);
    await waitFor(() => expect(boundBox).not.toBeChecked());
    expect(boundBox).toBeDisabled();
  });

  it('scopes proxy binding requests to remote execution environment when environmentId is provided', async () => {
    const requestedPaths: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = requestPath(input);
      requestedPaths.push(path);
      if (path === '/api/v1/execution-environments/env-remote/ai-provider/manus/account') {
        return jsonResponse({
          code: 0,
          accounts: [],
          revision: 1,
          current: {},
          configured: false,
          session_jwt_configured: true,
        });
      }
      if (path === '/api/v1/execution-environments/env-remote/ai-provider/manus/proxy') {
        return jsonResponse({
          code: 0,
          status: 'ready',
          enabled: true,
          address: 'http://127.0.0.1:17890',
          bound: true,
          bypass_all: false,
        });
      }
      throw new Error(`Unexpected request: ${path}`);
    });

    render(<ManusAPIKeySettings environmentId="env-remote" />);
    const checkbox = await screen.findByRole('checkbox');
    await waitFor(() => expect(checkbox).toBeChecked());
    expect(requestedPaths).toContain('/api/v1/execution-environments/env-remote/ai-provider/manus/proxy');
  });
});
