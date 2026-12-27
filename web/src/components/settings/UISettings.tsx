import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { defaultUIFont, getUIFontPreference, setUIFontPreference, uiFontGroups } from '../../utils/uiFont';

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
  const [font, setFont] = useState(getUIFontPreference);

  const changeTheme = (value: string) => {
    const next = themePreferences.find(option => option === value);
    if (!next) return;
    window.__sophiaTheme.setPreference(next);
    setPreference(next);
  };

  return (
    <div className="settings-section">
      <div className="settings-ui-fields">
        <div>
          <label htmlFor="settings-appearance" className="settings-label">{t('settings.appearance.label')}</label>
          <select
            id="settings-appearance"
            className="settings-input"
            value={preference}
            onChange={event => changeTheme(event.currentTarget.value)}
          >
            {themePreferences.map(option => (
              <option key={option} value={option}>{t(`settings.appearance.${option}`)}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="settings-ui-font" className="settings-label">{t('settings.uiFont.label')}</label>
          <select
            id="settings-ui-font"
            className="settings-input"
            value={font}
            onChange={event => {
              const next = event.currentTarget.value;
              setUIFontPreference(next);
              setFont(next);
            }}
          >
            <option value={defaultUIFont}>{t('settings.uiFont.default')}</option>
            {uiFontGroups.map(group => (
              <optgroup key={group.id} label={t(`settings.uiFont.groups.${group.id}`)}>
                {group.fonts.map(option => (
                  <option key={option.id} value={option.id}>
                    {t(`settings.uiFont.names.${option.id}`, { defaultValue: option.name })}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
      </div>
      <div className="settings-font-preview" role="group" aria-label={t('settings.uiFont.preview')}>
        <strong>Sophia · Aa 0123456789</strong>
        <span lang="zh-CN">{t('settings.uiFont.sampleChinese')}</span>
      </div>
    </div>
  );
}
