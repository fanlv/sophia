import type { ReactElement } from 'react';
import { GeneralSettings } from './GeneralSettings';
import { AccountSettings } from './AccountSettings';
import { UISettings } from './UISettings';
import { UserManagement } from './UserManagement';
import { RoleManagement } from './RoleManagement';
import { PromptSettings } from './PromptSettings';
import { SkillSettings } from './SkillSettings';
import { AIProviderInstallSettings, ManusAPIKeySettings } from './AIProviderInstallSettings';
import { ACPSettings } from './ACPSettings';
import { AIProviderRoleSettings } from './AIProviderRoleSettings';
import { LarkSettings } from './LarkSettings';
import { WeChatSettings } from './WeChatSettings';
import { AgentsSettings } from './AgentsSettings';
import { ProjectConventionsSettings } from './ProjectConventionsSettings';
import { EnvironmentScopedProviders } from './EnvironmentScopedProviders';
import { ExecutionEnvironmentSettings } from './ExecutionEnvironmentSettings';
import { LogsSettings } from './LogsSettings';
import { DataManagementSettings } from './DataManagementSettings';
import { APNSSettings } from './APNSSettings';
import { ShellNotificationSettings } from './ShellNotificationSettings';
import { AIProviderProxySettings, ProxyRoutingSettings } from './AIProviderProxySettings';
import { MessagePresetSettings } from './MessagePresetSettings';
import type { SettingsTab } from './Settings';
import './WeChatSettings.css';
import './AuthManagement.css';

interface SettingsPanelProps {
  activeTab: SettingsTab;
  agentId?: string;
  accountBusy: boolean;
  onAccountBusyChange: (busy: boolean) => void;
  onSettingsChanged?: () => void;
  onMessagePresetsDirtyChange: (dirty: boolean) => void;
}

export function SettingsPanel({
  activeTab, agentId, accountBusy, onAccountBusyChange, onSettingsChanged, onMessagePresetsDirtyChange,
}: SettingsPanelProps): ReactElement {
  switch (activeTab) {
    case 'general':
      return <GeneralSettings onSettingsChanged={onSettingsChanged} />;
    case 'agent':
      return <AgentsSettings />;
    case 'project-conventions':
      return <ProjectConventionsSettings />;
    case 'execution-environments':
      return <ExecutionEnvironmentSettings />;
    case 'message-presets':
      return <MessagePresetSettings onDirtyChange={onMessagePresetsDirtyChange} />;
    case 'account':
      return <AccountSettings busy={accountBusy} onBusyChange={onAccountBusyChange} />;
    case 'ui':
      return <UISettings />;
    case 'users':
      return <UserManagement />;
    case 'roles':
      return <RoleManagement />;
    case 'prompt':
      return <PromptSettings />;
    case 'skill':
      return <SkillSettings agentId={agentId} />;
    case 'aiProviders':
      return <EnvironmentScopedProviders>{environment =>
        <AIProviderInstallSettings key={environment?.id ?? 'local'} environmentId={environment?.id}
          environmentName={environment?.name} onSettingsChanged={onSettingsChanged} />}
      </EnvironmentScopedProviders>;
    case 'manus-api-key':
      return <EnvironmentScopedProviders>{environment =>
        <ManusAPIKeySettings key={environment?.id ?? 'local'} environmentId={environment?.id} />}
      </EnvironmentScopedProviders>;
    case 'ai-provider-env':
      return <EnvironmentScopedProviders>{environment =>
        <ACPSettings key={environment?.id ?? 'local'} environmentId={environment?.id} />}
      </EnvironmentScopedProviders>;
    case 'ai-provider-roles':
      return <AIProviderRoleSettings />;
    case 'lark':
      return <LarkSettings />;
    case 'wechat':
      return <WeChatSettings />;
    case 'storage':
      return <DataManagementSettings onHistoryChanged={onSettingsChanged} />;
    case 'proxy':
      return <EnvironmentScopedProviders>{environment =>
        <AIProviderProxySettings key={environment?.id ?? 'local'} environmentId={environment?.id} />}
      </EnvironmentScopedProviders>;
    case 'proxy-routing':
      return <EnvironmentScopedProviders>{environment =>
        <ProxyRoutingSettings key={environment?.id ?? 'local'} environmentId={environment?.id} />}
      </EnvironmentScopedProviders>;
    case 'apns':
      return <APNSSettings />;
    case 'shell-notifications':
      return <ShellNotificationSettings />;
    case 'logs':
      return <LogsSettings />;
  }
}
