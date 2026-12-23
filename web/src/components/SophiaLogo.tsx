import { useState } from 'react';
import { SidebarIcon } from './SidebarControls';
import './SophiaLogo.css';

export const MAIN_AGENT_LOGO_URL = '/api/v1/branding/logo';

export function SophiaLogo({ className, src = MAIN_AGENT_LOGO_URL }: { className: string; src?: string }) {
  const [failedSrc, setFailedSrc] = useState<string>();

  return (
    <span className={`sophia-logo ${className}`} aria-hidden="true">
      {failedSrc === src ? <SidebarIcon name="sophia" /> :
        <img key={src} src={src} alt="" onError={() => setFailedSrc(src)} />}
    </span>
  );
}
