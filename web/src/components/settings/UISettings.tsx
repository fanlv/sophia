import { useState } from 'react';
import { useTranslation } from 'react-i18next';

const themePreferences = ['system', 'light', 'dark'] as const;
type ThemePreference = (typeof themePreferences)[number];

declare global {
  interface Window {
    __sophiaTheme: {
      readonly preference: ThemePreference;
      setPreference: (preference: ThemePreference) => void;
    };
  }
}

export function UISettings() {
  const { t } = useTranslation();
  const [preference, setPreference] = useState(() => window.__sophiaTheme.preference);

  const changeTheme = (value: string) => {
    const next = themePreferences.find(option => option === value);
    if (!next) return;
    window.__sophiaTheme.setPreference(next);
    setPreference(next);
  };

  return (
    <div className="settings-section">
      <label htmlFor="settings-appearance" className="settings-label">{t('settings.appearance.label')}</label>
      <select
        id="settings-appearance"
        className="settings-input settings-appearance-select"
        value={preference}
        onChange={event => changeTheme(event.currentTarget.value)}
      >
        {themePreferences.map(option => (
          <option key={option} value={option}>{t(`settings.appearance.${option}`)}</option>
        ))}
      </select>
    </div>
  );
}
