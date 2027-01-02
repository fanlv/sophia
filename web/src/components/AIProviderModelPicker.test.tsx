import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AIProviderInfo, ModelInfoACP } from '../types';
import { ChatModelConfigurationPicker, ModelPicker } from './AIProviderModelPicker';

const manusProvider: AIProviderInfo[] = [
  { ai_provider_id: 'manus', type: 'manus', display_name: 'Manus', model_id: 'max', icon_url: '', available: true },
];

const groupedManusModels: ModelInfoACP[] = [
  { modelId: 'max', name: 'Max', group: 'manus_profile' },
  { modelId: 'standard', name: 'Standard', group: 'manus_profile' },
  { modelId: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', description: 'claude-sonnet-4-6 · 200K · S+', group: 'manus_custom' },
];

const ungroupedManusModels: ModelInfoACP[] = [
  { modelId: 'max', name: 'Max' },
  { modelId: 'standard', name: 'Standard' },
];

describe('AIProviderModelPicker Manus model groups', () => {
  it('groups built-in profiles and custom models in ChatModelConfigurationPicker', async () => {
    const user = userEvent.setup();
    const onSelectModel = vi.fn();

    render(
      <ChatModelConfigurationPicker
        aiProviders={manusProvider}
        providerId="manus"
        modelId="max"
        models={groupedManusModels}
        onSelectModel={onSelectModel}
      />,
    );

    await user.click(screen.getByRole('button', { name: /模型配置|Model configuration/i }));

    expect(screen.getByText(/Manus 档位（自动路由）|Manus profiles \(auto-routed\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Manus 指定模型|Manus custom models/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Claude Sonnet 4.6' }));
    expect(onSelectModel).toHaveBeenCalledWith('claude-sonnet-4-6');
  });

  it('keeps standard All models grouping when no custom Manus models exist', async () => {
    const user = userEvent.setup();

    render(
      <ChatModelConfigurationPicker
        aiProviders={manusProvider}
        providerId="manus"
        modelId="max"
        models={ungroupedManusModels}
        onSelectModel={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: /模型配置|Model configuration/i }));

    expect(screen.queryByText(/Manus 指定模型|Manus custom models/i)).not.toBeInTheDocument();
    expect(screen.getByText(/全部模型|All models/i)).toBeInTheDocument();
  });

  it('groups built-in profiles and custom models in ModelPicker', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(
      <ModelPicker
        label="模型"
        value="max"
        models={groupedManusModels}
        onChange={onChange}
      />,
    );

    await user.click(screen.getByRole('button', { name: '模型' }));

    expect(screen.getByText(/Manus 档位（自动路由）|Manus profiles \(auto-routed\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Manus 指定模型|Manus custom models/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Claude Sonnet 4.6' }));
    expect(onChange).toHaveBeenCalledWith('claude-sonnet-4-6');
  });
});
