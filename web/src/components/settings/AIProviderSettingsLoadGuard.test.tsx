import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ACPSettings } from './ACPSettings';

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
}

const aiProviderListResponse = {
  code: 0,
  ai_provider_list: [{
    ai_provider_id: 'ai-provider-one',
    type: 'ai-provider-one',
    model_id: '',
    display_name: 'AI Provider One',
    icon_url: '',
    available: true,
    models: { availableModels: [], currentModelId: '' },
  }],
};

describe('AI Provider settings load guards', () => {
  it('does not create a saveable environment template after a settings business error', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (init?.method === 'PUT') throw new Error(`Unexpected write request: ${url}`);
      if (url === '/api/v1/ai-provider/list') return jsonResponse(aiProviderListResponse);
      if (url === '/api/v1/ai-provider/catalog') {
        return jsonResponse({
          code: 0,
          aiProviders: [{ ai_provider_id: 'ai-provider-one', display_name: 'AI Provider One', installed: true }],
        });
      }
      if (url === '/api/v1/config/settings/get') {
        return jsonResponse({ code: -1, msg: 'settings snapshot unavailable' });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<ACPSettings />);

    expect(await screen.findByRole('alert')).toHaveTextContent('settings snapshot unavailable');
    expect(screen.queryByTestId('acp-settings-save-button')).toBeNull();
    expect(screen.queryByDisplayValue('http_proxy')).toBeNull();
    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
    });
  });
});
