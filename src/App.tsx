import { useCallback, useEffect, useState } from 'react';
import { LegalModal, SignInModal } from './components/Modals.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { DownloadPage } from './pages/DownloadPage.tsx';
import { LandingPage } from './pages/LandingPage.tsx';
import { UploadExperiencePage, type StagedUploadFile } from './pages/UploadExperiencePage.tsx';
import type { AppRoute, ExpirationOption, ShareRecord, WorkspaceSettings } from './types.ts';
import { getFileExtension } from './utils/format.ts';

function parseRoute(pathname: string): AppRoute {
  if (pathname.startsWith('/d/')) {
    const code = pathname.slice(3).split('/')[0] || '';
    if (code) return { page: 'download', code };
  }
  if (pathname === '/upload') return { page: 'upload' };
  if (pathname === '/dashboard') return { page: 'dashboard', tab: 'overview' };
  if (pathname === '/dashboard/files') return { page: 'dashboard', tab: 'my-files' };
  if (pathname === '/dashboard/shared') return { page: 'dashboard', tab: 'shared-files' };
  if (pathname === '/dashboard/settings') return { page: 'dashboard', tab: 'settings' };
  return { page: 'landing' };
}

function routeToPath(route: AppRoute): string {
  switch (route.page) {
    case 'upload':
      return '/upload';
    case 'dashboard':
      if (route.tab === 'my-files') return '/dashboard/files';
      if (route.tab === 'shared-files') return '/dashboard/shared';
      if (route.tab === 'settings') return '/dashboard/settings';
      return '/dashboard';
    case 'download':
      return `/d/${route.code}`;
    case 'landing':
    default:
      return '/';
  }
}

const DEFAULT_SETTINGS: WorkspaceSettings = {
  displayName: 'Alex Mercer',
  email: 'alex@studio.io',
  defaultExpiration: '24h',
  defaultDownloadLimit: null,
  requirePasswordByDefault: false,
};

export default function App() {
  const [route, setRoute] = useState<AppRoute>(() => parseRoute(window.location.pathname));
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem('pugyolink_theme') === 'dark';
    } catch {
      return false;
    }
  });
  const [isSignedIn, setIsSignedIn] = useState<boolean>(() => {
    try {
      return localStorage.getItem('pugyolink_signed_in') === 'true';
    } catch {
      return false;
    }
  });
  const [signInOpen, setSignInOpen] = useState(false);
  const [legalModal, setLegalModal] = useState<'privacy' | 'terms' | null>(null);
  const [stagedFiles, setStagedFiles] = useState<StagedUploadFile[]>([]);
  const [shares, setShares] = useState<ShareRecord[]>([]);
  const [loadingShares, setLoadingShares] = useState(true);
  const [settings, setSettings] = useState<WorkspaceSettings>(DEFAULT_SETTINGS);

  // Sync dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('pugyolink_theme', isDark ? 'dark' : 'light');
    } catch {
      // Ignore storage failures
    }
  }, [isDark]);

  // Listen for browser back/forward
  useEffect(() => {
    const onPopState = () => {
      setRoute(parseRoute(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((nextRoute: AppRoute) => {
    const nextPath = routeToPath(nextRoute);
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
    setRoute(nextRoute);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const loadShares = useCallback(async () => {
    setLoadingShares(true);
    try {
      const res = await fetch('/api/shares');
      if (res.ok) {
        const data = (await res.json()) as { shares: ShareRecord[] };
        setShares(data.shares);
      }
    } finally {
      setLoadingShares(false);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      const res = await fetch('/api/settings');
      if (res.ok) {
        const data = (await res.json()) as { settings: WorkspaceSettings };
        setSettings(data.settings);
      }
    } catch {
      // Keep default settings
    }
  }, []);

  useEffect(() => {
    loadShares();
    loadSettings();
  }, [loadShares, loadSettings]);

  const handleNavigateLanding = (anchor?: 'how-it-works' | 'features') => {
    navigate({ page: 'landing' });
    if (anchor) {
      window.setTimeout(() => {
        const el = document.getElementById(anchor);
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    }
  };

  const handleFilesSelected = (files: File[]) => {
    const mapped: StagedUploadFile[] = files.map((f) => ({
      id: crypto.randomUUID(),
      name: f.name,
      sizeBytes: f.size,
      mimeType: f.type || 'application/octet-stream',
      extension: getFileExtension(f.name),
      file: f,
    }));
    setStagedFiles(mapped);
    navigate({ page: 'upload' });
  };

  const handleSignIn = async (email: string) => {
    setIsSignedIn(true);
    try {
      localStorage.setItem('pugyolink_signed_in', 'true');
    } catch {
      // Ignore
    }
    if (email && email !== settings.email) {
      await handleSaveSettings({ email });
    }
    setSignInOpen(false);
    navigate({ page: 'dashboard', tab: 'overview' });
  };

  const handleSignOut = () => {
    setIsSignedIn(false);
    try {
      localStorage.removeItem('pugyolink_signed_in');
    } catch {
      // Ignore
    }
    navigate({ page: 'landing' });
  };

  const handleSaveSettings = async (updated: Partial<WorkspaceSettings>) => {
    const res = await fetch('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updated),
    });
    if (res.ok) {
      const data = (await res.json()) as { settings: WorkspaceSettings };
      setSettings(data.settings);
    }
  };

  const handleUpdateShare = async (
    code: string,
    patch: { expiration?: ExpirationOption; revoked?: boolean }
  ) => {
    const res = await fetch(`/api/shares/${encodeURIComponent(code)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const data = (await res.json()) as { share: ShareRecord };
      setShares((prev) => prev.map((s) => (s.code === code ? data.share : s)));
    }
  };

  const handleDeleteShare = async (code: string) => {
    const res = await fetch(`/api/shares/${encodeURIComponent(code)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      setShares((prev) => prev.filter((s) => s.code !== code));
    }
  };

  const handleUploadComplete = (newShare: ShareRecord) => {
    setShares((prev) => [newShare, ...prev]);
  };

  return (
    <div className="min-h-screen bg-light-background text-light-on-background dark:bg-dark-background dark:text-dark-on-background font-body antialiased transition-colors duration-state-change">
      {route.page === 'landing' && (
        <LandingPage
          isDark={isDark}
          onToggleTheme={() => setIsDark((d) => !d)}
          isSignedIn={isSignedIn}
          onOpenSignIn={() => setSignInOpen(true)}
          onNavigateDashboard={() => navigate({ page: 'dashboard', tab: 'overview' })}
          onFilesSelected={handleFilesSelected}
          onNavigateUpload={() => navigate({ page: 'upload' })}
          onOpenLegal={(kind) => setLegalModal(kind)}
          onNavigateLanding={handleNavigateLanding}
        />
      )}

      {route.page === 'upload' && (
        <UploadExperiencePage
          isDark={isDark}
          onToggleTheme={() => setIsDark((d) => !d)}
          isSignedIn={isSignedIn}
          onOpenSignIn={() => setSignInOpen(true)}
          onNavigateDashboard={() => navigate({ page: 'dashboard', tab: 'overview' })}
          onNavigateLanding={handleNavigateLanding}
          stagedFiles={stagedFiles}
          onUpdateStagedFiles={setStagedFiles}
          settings={settings}
          onUploadComplete={handleUploadComplete}
          onOpenShareLink={(code) => navigate({ page: 'download', code })}
        />
      )}

      {route.page === 'dashboard' && (
        <DashboardPage
          activeTab={route.tab}
          onChangeTab={(tab) => navigate({ page: 'dashboard', tab })}
          isDark={isDark}
          onToggleTheme={() => setIsDark((d) => !d)}
          shares={shares}
          isLoading={loadingShares}
          settings={settings}
          onSaveSettings={handleSaveSettings}
          onNavigateLanding={() => navigate({ page: 'landing' })}
          onNavigateUpload={() => navigate({ page: 'upload' })}
          onOpenShareLink={(code) => navigate({ page: 'download', code })}
          onUpdateShare={handleUpdateShare}
          onDeleteShare={handleDeleteShare}
          onSignOut={handleSignOut}
        />
      )}

      {route.page === 'download' && (
        <DownloadPage
          code={route.code}
          isDark={isDark}
          onToggleTheme={() => setIsDark((d) => !d)}
          isSignedIn={isSignedIn}
          onOpenSignIn={() => setSignInOpen(true)}
          onNavigateDashboard={() => navigate({ page: 'dashboard', tab: 'overview' })}
          onNavigateLanding={handleNavigateLanding}
          onDownloadRecorded={loadShares}
        />
      )}

      <SignInModal
        isOpen={signInOpen}
        onClose={() => setSignInOpen(false)}
        onSignIn={handleSignIn}
      />

      <LegalModal
        kind={legalModal}
        onClose={() => setLegalModal(null)}
      />
    </div>
  );
}
