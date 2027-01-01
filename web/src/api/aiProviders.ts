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

export async function fetchAIProviderList(environmentId?: string): Promise<AIProviderList> {
  const suffix = environmentId && environmentId !== 'local' ? `?environmentId=${encodeURIComponent(environmentId)}` : '';
  const response = await fetch(`/api/v1/ai-provider/list${suffix}`);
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

export async function fetchAvailableAIProviderList(environmentId?: string): Promise<AIProviderList> {
  const list = await fetchAIProviderList(environmentId);
  return { ...list, aiProviders: list.aiProviders.filter((aiProvider) => aiProvider.available !== false) };
}
