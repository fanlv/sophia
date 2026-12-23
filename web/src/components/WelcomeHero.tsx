import { useTranslation } from 'react-i18next';
import type { JobAgentIdentity } from '../types';
import { AgentAvatar } from './AgentAvatar';
import { SophiaLogo } from './SophiaLogo';
import './WelcomeHero.css';

interface WelcomeHeroProps {
  agent?: JobAgentIdentity;
  onSuggestionClick?: (text: string) => void;
  disabled?: boolean;
}

export function WelcomeHero({ agent, onSuggestionClick, disabled }: WelcomeHeroProps) {
  const { t } = useTranslation();

  const suggestions = [
    { text: t('welcome.suggestions.weather'), emoji: '☀️' },
    { text: t('welcome.suggestions.aiProgress'), emoji: '🔍' },
    { text: t('welcome.suggestions.whatCanYouDo'), emoji: '🤔' },
    { text: t('welcome.suggestions.claudeProgress'), emoji: '❤️‍🔥' },
    { text: t('welcome.suggestions.hotNews'), emoji: '📰' },
  ];

  return (
    <div className="welcome-hero">
      {agent ? (
        <span className="welcome-hero-logo">
          <AgentAvatar name={agent.name} avatarUrl={agent.avatarUrl} color={agent.color} size={46} />
        </span>
      ) : <SophiaLogo className="welcome-hero-logo" />}
      <h1 className="welcome-hero-title">{t('welcome.title')}</h1>
      <p className="welcome-hero-subtitle">{t('welcome.subtitle')}</p>
      <div className="welcome-hero-suggestions">
        {suggestions.map((item, index) => (
          <span
            key={index}
            className="welcome-hero-tag"
            onClick={() => !disabled && onSuggestionClick?.(item.text)}
          >
            {item.emoji} {item.text}
          </span>
        ))}
      </div>
    </div>
  );
}
