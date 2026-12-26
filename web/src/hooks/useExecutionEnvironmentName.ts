import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { listExecutionEnvironments } from '../api/executionEnvironments';

export function useExecutionEnvironmentName(id?: string) {
  const { t } = useTranslation();
  const [environment, setEnvironment] = useState<{ id: string; name: string }>();
  useEffect(() => {
    if (!id || id === 'local') return;
    const controller = new AbortController();
    void listExecutionEnvironments(controller.signal).then(items => {
      if (controller.signal.aborted) return;
      const entry = items.find(item => item.id === id);
      if (entry) setEnvironment(entry);
    }).catch(() => {});
    return () => controller.abort();
  }, [id]);
  if (!id || id === 'local') return t('executionEnvironments.local');
  return environment?.id === id ? environment.name : id;
}
