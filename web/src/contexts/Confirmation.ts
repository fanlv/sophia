import { createContext, useCallback, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConfirmationOptions } from '../components/ConfirmDialog';

export type RequestConfirmation = (options: ConfirmationOptions, signal?: AbortSignal) => Promise<boolean>;

export const ConfirmationContext = createContext<RequestConfirmation>(() => {
  throw new Error('ConfirmationProvider is missing');
});

export function useConfirmation() {
  return useContext(ConfirmationContext);
}

export function useDiscardConfirmation() {
  const confirm = useConfirmation();
  const { t } = useTranslation();
  return useCallback((message: string, signal?: AbortSignal) => confirm({
    title: t('common.discardChangesTitle'),
    message,
    confirmLabel: t('common.discardChanges'),
    destructive: true,
  }, signal), [confirm, t]);
}
