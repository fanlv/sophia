import { useState, type InputHTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';
import type { TOTPEnrollment } from '../api/totp';
import { copyToClipboard } from '../utils/clipboard';
import './TOTPFields.css';

type CodeInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  value: string;
  onChange: (code: string) => void;
};

export function TOTPCodeInput({ value, onChange, ...props }: CodeInputProps) {
  const { t } = useTranslation();
  return <input
    {...props}
    type="text"
    inputMode="numeric"
    autoComplete="one-time-code"
    placeholder={t('totp.code')}
    aria-label={t('totp.code')}
    value={value}
    onChange={event => onChange(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
  />;
}

export function TOTPEnrollmentDetails({ enrollment }: { enrollment: TOTPEnrollment }) {
  const { t } = useTranslation();
  return (
    <div className="totp-enrollment">
      <p>{t('totp.scanOrEnter')}</p>
      <img
        className="totp-qr"
        src={'data:image/png;base64,' + enrollment.qrPng}
        alt={t('totp.qr')}
        width={168}
        height={168}
      />
      <div className="totp-secret">
        <span>{t('totp.setupKey')}</span>
        <code data-testid="totp-setup-key">{enrollment.secret}</code>
      </div>
    </div>
  );
}

export function TOTPRecoveryCodes({ codes }: { codes: string[] }) {
  const { t } = useTranslation();
  const [copyStatus, setCopyStatus] = useState('');
  return (
    <div className="totp-recovery">
      <p>{t('totp.saveRecoveryCodes')}</p>
      <ul className="totp-recovery-codes" aria-label={t('totp.recoveryCodes')}>
        {codes.map(code => <li key={code}><code>{code}</code></li>)}
      </ul>
      <button type="button" className="settings-btn" onClick={async (event) => {
        try {
          await copyToClipboard(codes.join('\n'), event.currentTarget.closest('dialog') ?? document.body);
          setCopyStatus(t('totp.copied'));
        } catch (error) {
          setCopyStatus(error instanceof Error ? error.message : String(error));
        }
      }}>{t('totp.copyRecoveryCodes')}</button>
      {copyStatus && <p role="status">{copyStatus}</p>}
    </div>
  );
}
