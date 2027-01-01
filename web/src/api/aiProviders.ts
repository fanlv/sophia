import type { AIProviderInfo } from '../types';
import { readAPIResponse } from './response';

interface AIProviderListResponse {
  code: number;
  ai_provider_list?: AIProviderInfo[];
  workdir?: string;
  job_enable?: boolean;
}

interface AIProviderList {
  aiProviders: AIProviderInfo[];
  workdir: string;
  jobEnable: boolean;
}

export async function fetchAIProviderList(environmentId?: string, signal?: AbortSignal): Promise<AIProviderList> {
  const suffix = environmentId && environmentId !== 'local' ? `?environmentId=${encodeURIComponent(environmentId)}` : '';
  const response = await fetch(`/api/v1/ai-provider/list${suffix}`, { signal });
  const data = await readAPIResponse<AIProviderListResponse>(response);
  if (!Array.isArray(data.ai_provider_list)) {
    throw new Error('GET /api/v1/ai-provider/list: response is missing ai_provider_list');
  }
  return {
    aiProviders: data.ai_provider_list.map(provider => ({
      ...provider,
      providerDefaultModelId: provider.models?.currentModelId || provider.model_id,
    })),
    workdir: data.workdir || '',
    jobEnable: !!data.job_enable,
  };
}

export async function fetchChatAIProviderCatalog(environmentId?: string, signal?: AbortSignal): Promise<AIProviderList> {
  const list = await fetchAIProviderList(environmentId, signal);
  if (environmentId && environmentId !== 'local' && !list.aiProviders.some(provider => provider.available !== false)) {
    // The daemon can report failed model probes in a successful catalog response.
    const errors = list.aiProviders.flatMap(provider => provider.error ? [`${provider.display_name}\n${provider.error}`] : []);
    if (errors.length) throw new Error(errors.join('\n\n'));
  }
  return list;
}

export async function fetchAvailableAIProviderList(environmentId?: string): Promise<AIProviderList> {
  const list = await fetchAIProviderList(environmentId);
  return { ...list, aiProviders: list.aiProviders.filter((aiProvider) => aiProvider.available !== false) };
}
