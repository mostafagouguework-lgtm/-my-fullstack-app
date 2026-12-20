import React, { useEffect, useState } from 'react';
import {
  Bell,
  BookOpen,
  ChevronDown,
  FolderKanban,
  Globe,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  UploadCloud,
  Users,
  X,
} from 'lucide-react';
import { BrandMark } from '../components/Brand.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch, formatRelative } from '../lib/api.ts';
import type { ActivityLog, DashboardTab } from '../types.ts';
import { OverviewView } from './OverviewView.tsx';
import { ProjectsView } from './ProjectsView.tsx';
import { NewDeploymentView } from './NewDeploymentView.tsx';
import { DeploymentsListView } from './DeploymentsListView.tsx';
import { DeploymentDetailView } from './DeploymentDetailView.tsx';
import { ProjectDetailView } from './ProjectDetailView.tsx';
import { DomainsView } from './DomainsView.tsx';
import { SettingsView, TeamView } from './TeamSettingsViews.tsx';
import { AdminView } from './AdminView.tsx';
import { DocsPage } from '../pages/DocsPage.tsx';

export function DashboardShell({
  onGoHome,
  onNotify,
}: {
  onGoHome: () => void;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}) {
  const { user, logout } = useAuth();
  const [tab, setTab] = useState<DashboardTab>('overview');
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedDeploymentId, setSelectedDeploymentId] = useState<string | null>(null);
  const [deployTargetProjectId, setDeployTargetProjectId] = useState<string | null>(null);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [notifications, setNotifications] = useState<ActivityLog[]>([]);

  useEffect(() => {
    if (!notifOpen) return;
    apiFetch<{ notifications: ActivityLog[] }>('/api/notifications')
      .then((res) => setNotifications(res.notifications))
      .catch(() => {});
  }, [notifOpen]);

  const navItems: {
    id: DashboardTab;
    label: string;
    Icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'overview', label: 'Overview', Icon: LayoutDashboard },
    { id: 'projects', label: 'My Projects', Icon: FolderKanban },
    { id: 'new-deployment', label: 'New Deployment', Icon: UploadCloud },
    { id: 'deployments', label: 'Deployments', Icon: History },
    { id: 'domains', label: 'Domains', Icon: Globe },
    { id: 'team', label: 'Team', Icon: Users },
    { id: 'settings', label: 'Settings', Icon: Settings },
    { id: 'docs', label: 'Documentation', Icon: BookOpen },
  ];

  if (user?.role === 'admin') {
    navItems.push({ id: 'admin', label: 'Admin', Icon: ShieldCheck });
  }

  const goTab = (next: DashboardTab) => {
    if (next !== 'new-deployment') setDeployTargetProjectId(null);
    setTab(next);
    setMobileSidebarOpen(false);
    setNotifOpen(false);
    setAccountOpen(false);
  };

  const openProject = (projectId: string) => {
    setSelectedProjectId(projectId);
    setTab('project-detail');
  };

  const openDeployment = (deploymentId: string) => {
    setSelectedDeploymentId(deploymentId);
    setTab('deployment-detail');
  };

  const startRedeploy = (projectId: string) => {
    setDeployTargetProjectId(projectId);
    setTab('new-deployment');
  };

  const initials = (user?.displayName || user?.email || 'G')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  const sidebarContent = (
    <div className="flex flex-col h-full justify-between p-5 text-[#FCFCFC]">
      <div>
        <button
          type="button"
          onClick={onGoHome}
          className="flex items-center gap-2.5 px-2 py-2 text-[15.5px] font-medium tracking-[-0.02em] cursor-pointer"
        >
          <BrandMark className="w-6 h-6" tone="dark" />
          <span>GOG Deploy</span>
        </button>

        <nav className="mt-7 space-y-1">
          {navItems.map((item) => {
            const Icon = item.Icon;
            const active =
              tab === item.id ||
              (item.id === 'projects' && tab === 'project-detail') ||
              (item.id === 'deployments' && tab === 'deployment-detail');
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => goTab(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-[13.5px] transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#F8EC9E] text-[#100C20] font-medium'
                    : 'text-[#B7B5C6] hover:bg-white/8 hover:text-[#FCFCFC]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="pt-5 border-t border-white/10">
        <button
          type="button"
          onClick={async () => {
            await logout();
            onGoHome();
            onNotify('info', 'Signed out.');
          }}
          className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-[13.5px] text-[#B7B5C6] hover:bg-white/8 hover:text-[#FCFCFC] transition-colors cursor-pointer"
        >
          <LogOut className="w-4 h-4 shrink-0" />
          <span>Log out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#100C20] p-0 lg:p-3 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-[248px] shrink-0 sticky top-3 h-[calc(100vh-24px)]">
        {sidebarContent}
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileSidebarOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden bg-black/55 backdrop-blur-sm"
          onClick={() => setMobileSidebarOpen(false)}
        >
          <div
            className="w-[260px] max-w-[82vw] h-full bg-[#100C20] shadow-2xl relative"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(false)}
              aria-label="Close navigation"
              className="absolute top-4 right-4 p-2 rounded-full text-[#B7B5C6] hover:bg-white/10 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
            {sidebarContent}
          </div>
        </div>
      )}

      {/* Main Content Stage */}
      <div className="flex-1 min-w-0 bg-[#FCFCFC] lg:rounded-[28px] flex flex-col min-h-screen lg:min-h-[calc(100vh-24px)] overflow-x-hidden">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 bg-[#FCFCFC]/90 backdrop-blur border-b border-[#141123]/8 px-5 sm:px-8 py-3.5 flex items-center justify-between gap-4 lg:rounded-t-[28px]">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open menu"
              className="lg:hidden p-2 -ml-2 rounded-xl hover:bg-[#E8E8E8] cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-[13.5px] text-[#5D5B66] truncate capitalize">
              {tab.replace('-', ' ')}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Notifications */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen((v) => !v);
                  setAccountOpen(false);
                }}
                aria-label="Notifications"
                className="p-2.5 rounded-full hover:bg-[#E8E8E8] text-[#5D5B66] hover:text-[#141123] transition-colors cursor-pointer"
              >
                <Bell className="w-4 h-4" />
              </button>
              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 max-w-[90vw] rounded-[22px] bg-[#FCFCFC] border border-[#141123]/12 shadow-2xl p-4 z-40">
                  <div className="text-[13px] font-medium text-[#141123] mb-3">
                    Recent Activity
                  </div>
                  {notifications.length === 0 ? (
                    <p className="text-[12.5px] text-[#5D5B66] py-4 text-center">
                      No recent notifications yet.
                    </p>
                  ) : (
                    <div className="space-y-3 max-h-72 overflow-y-auto night-scroll">
                      {notifications.map((n) => (
                        <div key={n.id} className="text-[12.5px] pb-2.5 border-b border-[#141123]/6 last:border-0">
                          <div className="text-[#141123] leading-snug">{n.summary}</div>
                          <div className="text-[11.5px] text-[#5D5B66] mt-0.5 tabular-nums">
                            {formatRelative(n.createdAt)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Account Menu */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setAccountOpen((v) => !v);
                  setNotifOpen(false);
                }}
                className="flex items-center gap-2.5 pl-1 pr-3 py-1 rounded-full hover:bg-[#E8E8E8] transition-colors cursor-pointer"
              >
                <span className="w-8 h-8 rounded-full bg-[#100C20] text-[#F8EC9E] text-[12px] font-medium flex items-center justify-center shrink-0">
                  {initials}
                </span>
                <span className="hidden sm:inline text-[13.5px] font-medium text-[#141123] max-w-[140px] truncate">
                  {user?.displayName}
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-[#5D5B66]" />
              </button>

              {accountOpen && (
                <div className="absolute right-0 mt-2 w-56 rounded-[20px] bg-[#FCFCFC] border border-[#141123]/12 shadow-2xl p-2 z-40 text-[13.5px]">
                  <div className="px-3 py-2 border-b border-[#141123]/8 mb-1">
                    <div className="font-medium text-[#141123] truncate">{user?.displayName}</div>
                    <div className="text-[12px] text-[#5D5B66] truncate">{user?.email}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => goTab('settings')}
                    className="w-full text-left px-3 py-2 rounded-xl hover:bg-[#E8E8E8] cursor-pointer"
                  >
                    Account Settings
                  </button>
                  {user?.role === 'admin' && (
                    <button
                      type="button"
                      onClick={() => goTab('admin')}
                      className="w-full text-left px-3 py-2 rounded-xl hover:bg-[#E8E8E8] cursor-pointer"
                    >
                      Admin Console
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onGoHome}
                    className="w-full text-left px-3 py-2 rounded-xl hover:bg-[#E8E8E8] cursor-pointer"
                  >
                    Landing Page
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await logout();
                      onGoHome();
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl text-[#B91C1C] hover:bg-red-50 cursor-pointer"
                  >
                    Log out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Active View Content */}
        <main className="flex-1 p-5 sm:p-8 lg:p-10 max-w-[1280px] w-full mx-auto">
          {tab === 'overview' && (
            <OverviewView
              onNewProject={() => goTab('new-deployment')}
              onOpenProjects={() => goTab('projects')}
              onOpenDeployment={openDeployment}
              onNotify={onNotify}
            />
          )}
          {tab === 'projects' && (
            <ProjectsView
              onNewProject={() => goTab('new-deployment')}
              onOpenProject={openProject}
              onRedeployProject={startRedeploy}
              onNotify={onNotify}
            />
          )}
          {tab === 'new-deployment' && (
            <NewDeploymentView
              initialProjectId={deployTargetProjectId}
              onDeployed={openDeployment}
              onNotify={onNotify}
            />
          )}
          {tab === 'deployments' && (
            <DeploymentsListView onOpenDeployment={openDeployment} />
          )}
          {tab === 'deployment-detail' && selectedDeploymentId && (
            <DeploymentDetailView
              deploymentId={selectedDeploymentId}
              onBack={() =>
                selectedProjectId ? setTab('project-detail') : setTab('deployments')
              }
              onSelectDeployment={openDeployment}
              onRedeployProject={startRedeploy}
              onNotify={onNotify}
            />
          )}
          {tab === 'project-detail' && selectedProjectId && (
            <ProjectDetailView
              projectId={selectedProjectId}
              onBack={() => setTab('projects')}
              onRedeploy={startRedeploy}
              onOpenDeployment={openDeployment}
              onNotify={onNotify}
            />
          )}
          {tab === 'domains' && <DomainsView onNotify={onNotify} />}
          {tab === 'team' && <TeamView onNotify={onNotify} />}
          {tab === 'settings' && <SettingsView onNotify={onNotify} />}
          {tab === 'docs' && <DocsPage embedded />}
          {tab === 'admin' && user?.role === 'admin' && <AdminView onNotify={onNotify} />}
        </main>
      </div>
    </div>
  );
}
