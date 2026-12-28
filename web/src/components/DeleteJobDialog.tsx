import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from './ConfirmDialog';

export function DeleteJobDialog({ jobTitle, onClose, onConfirm }: {
  jobTitle?: string;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      title={t('sidebar.deleteJob')}
      confirmLabel={t('common.delete')}
      destructive
      onClose={onClose}
      onConfirm={onConfirm}
      message={<>
        <p className="form-dialog-message">{t('home.confirmDeleteJob', { title: jobTitle?.trim() || t('home.untitledJob') })}</p>
        <p className="form-dialog-message">{t('home.deleteJobDescription')}</p>
      </>}
    />
  );
}
