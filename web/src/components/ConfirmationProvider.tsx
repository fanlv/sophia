import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ConfirmationContext, type RequestConfirmation } from '../contexts/Confirmation';
import { ConfirmDialog, type ConfirmationOptions } from './ConfirmDialog';

interface PendingConfirmation {
  id: number;
  options: ConfirmationOptions;
  resolve: (confirmed: boolean) => void;
  signal?: AbortSignal;
  abort: () => void;
}

export function ConfirmationProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingConfirmation | null>(null);
  const active = useRef<PendingConfirmation | null>(null);
  const nextId = useRef(0);

  const settle = useCallback((request: PendingConfirmation, confirmed: boolean) => {
    if (active.current !== request) return;
    active.current = null;
    request.signal?.removeEventListener('abort', request.abort);
    setPending(null);
    request.resolve(confirmed);
  }, []);

  const requestConfirmation = useCallback<RequestConfirmation>((options, signal) => {
    if (active.current || signal?.aborted) return Promise.resolve(false);
    return new Promise(resolve => {
      const request: PendingConfirmation = {
        id: ++nextId.current, options, resolve, signal, abort: () => settle(request, false),
      };
      active.current = request;
      signal?.addEventListener('abort', request.abort, { once: true });
      setPending(request);
    });
  }, [settle]);

  useEffect(() => () => {
    if (active.current) settle(active.current, false);
  }, [settle]);

  return (
    <ConfirmationContext.Provider value={requestConfirmation}>
      {children}
      {pending && <ConfirmDialog key={pending.id} {...pending.options}
        onClose={() => settle(pending, false)} onConfirm={() => settle(pending, true)} />}
    </ConfirmationContext.Provider>
  );
}
