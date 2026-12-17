import { useCallback, useEffect, useState } from 'react';
import { LegalModal, SignInModal } from './components/Modals.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { DownloadPage } from './pages/DownloadPage.tsx';
import { LandingPage } from './pages/LandingPage.tsx';
import { UploadExperiencePage, type StagedUploadFile } from './pages/UploadExperiencePage.tsx';
import {
  claimGuestOwnership,
  deleteOwnerFile,
  deleteUserAccount,
  fetchSessionMe,
  listOwnerShares,
  previewSignIn,
  revokeOrRestoreShare,
  setPreviewJwt,
  updateShare,
  updateUserProfile,
} from './services/api.ts';
import { signOutSupabase, supabase } from './services/supabaseClient.ts';
import type { AppRoute, ExpirationOption, ShareRecord, WorkspaceSettings } from './types.ts';
import { getFileExtension } from './utils/format.ts';

function parseRoute(pathname: string): AppRoute {
  if (pathname.startsWith('/s/')) {
    const token = pathname.slice(3).split('/')[0] || '';
    if (token) return { page: 'download', token };
  }
  if (pathname.startsWith('/d/')) {
    const token = pathname.slice(3).split('/')[0] || '';
    if (token) return { page: 'download', token };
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
      return `/s/${route.token}`;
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
  const [appMode, setAppMode] = useState<'preview' | 'production'>('preview');
  const [googleOAuthEnabled, setGoogleOAuthEnabled] = useState(false);
  const [isSignedIn, setIsSignedIn] = useState(false);
  const [signInOpen, setSignInOpen] = useState(false);
  const [legalModal, setLegalModal] = useState<'privacy' | 'terms' | null>(null);
  const [stagedFiles, setStagedFiles] = useState<StagedUploadFile[]>([]);
  const [shares, setShares] = useState<ShareRecord[]>([]);
  const [loadingShares, setLoadingShares] = useState(true);
  const [settings, setSettings] = useState<WorkspaceSettings>(DEFAULT_SETTINGS);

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

  const refreshSessionAndShares = useCallback(async () => {
    setLoadingShares(true);
    try {
      const me = await fetchSessionMe();
      setAppMode(me.appMode);
      setGoogleOAuthEnabled(me.googleOAuthEnabled);

      const userSignedIn = me.identityType === 'user' && Boolean(me.profile);
      setIsSignedIn(userSignedIn);

      if (me.profile) {
        setSettings({
          displayName: me.profile.displayName,
          email: me.profile.email,
          defaultExpiration: me.profile.defaultExpiration,
          defaultDownloadLimit: me.profile.defaultDownloadLimit,
          requirePasswordByDefault: false,
        });
      }

      if (me.authenticated) {
        const list = await listOwnerShares();
        setShares(list);
      } else {
        setShares([]);
      }
    } catch {
      setShares([]);
    } finally {
      setLoadingShares(false);
    }
  }, []);

  // Handle OAuth /auth/callback & initial session load
  useEffect(() => {
    let active = true;

    const bootstrap = async () => {
      if (window.location.pathname === '/auth/callback' && supabase) {
        try {
          const { data } = await supabase.auth.getSession();
          if (data.session) {
            await claimGuestOwnership().catch(() => null);
          }
        } finally {
          if (active) {
            window.history.replaceState(null, '', '/dashboard');
            setRoute({ page: 'dashboard', tab: 'overview' });
          }
        }
      }
      if (active) {
        await refreshSessionAndShares();
      }
    };

    bootstrap();

    if (supabase) {
      const { data: sub } = supabase.auth.onAuthStateChange(async (event, session) => {
        if (!active) return;
        if (event === 'SIGNED_IN' && session) {
          await claimGuestOwnership().catch(() => null);
          await refreshSessionAndShares();
        } else if (event === 'SIGNED_OUT') {
          await refreshSessionAndShares();
        }
      });
      return () => {
        active = false;
        sub.subscription.unsubscribe();
      };
    }

    return () => {
      active = false;
    };
  }, [refreshSessionAndShares]);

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

  const handlePreviewSignIn = async (email: string) => {
    await previewSignIn(email);
    await claimGuestOwnership().catch(() => null);
    await refreshSessionAndShares();
    setSignInOpen(false);
    navigate({ page: 'dashboard', tab: 'overview' });
  };

  const handleSignOut = async () => {
    setPreviewJwt(null);
    await signOutSupabase();
    await refreshSessionAndShares();
    navigate({ page: 'landing' });
  };

  const handleDeleteAccount = async () => {
    await deleteUserAccount();
    setPreviewJwt(null);
    await signOutSupabase();
    await refreshSessionAndShares();
    navigate({ page: 'landing' });
  };

  const handleSaveSettings = async (updated: Partial<WorkspaceSettings>) => {
    const res = await updateUserProfile(updated);
    setSettings((prev) => ({
      ...prev,
      displayName: res.profile.displayName,
      email: res.profile.email,
      defaultExpiration: res.profile.defaultExpiration,
      defaultDownloadLimit: res.profile.defaultDownloadLimit,
    }));
  };

  const handleUpdateShare = async (
    shareId: string,
    patch: { expirationWindow?: ExpirationOption; regenerateToken?: boolean }
  ): Promise<ShareRecord | null> => {
    const res = await updateShare(shareId, patch);
    setShares((prev) => prev.map((s) => (s.id === shareId ? res.share : s)));
    return res.share;
  };

  const handleRevokeShare = async (shareId: string, restore = false) => {
    const updated = await revokeOrRestoreShare(shareId, restore);
    setShares((prev) => prev.map((s) => (s.id === shareId ? updated : s)));
  };

  const handleDeleteShareFiles = async (fileIds: string[]) => {
    for (const fileId of fileIds) {
      await deleteOwnerFile(fileId);
    }
    await refreshSessionAndShares();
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
          onOpenShareLink={(token) => navigate({ page: 'download', token })}
        />
      )}

      {route.page === 'dashboard' && (
        <DashboardPage
          activeTab={route.tab}
          onChangeTab={(tab) => navigate({ page: 'dashboard', tab })}
          isDark={isDark}
          onToggleTheme={() => setIsDark((d) => !d)}
          isSignedIn={isSignedIn}
          onOpenSignIn={() => setSignInOpen(true)}
          shares={shares}
          isLoading={loadingShares}
          settings={settings}
          onSaveSettings={handleSaveSettings}
          onNavigateLanding={() => navigate({ page: 'landing' })}
          onNavigateUpload={() => navigate({ page: 'upload' })}
          onOpenShareLink={(token) => navigate({ page: 'download', token })}
          onUpdateShare={handleUpdateShare}
          onRevokeShare={handleRevokeShare}
          onDeleteShareFiles={handleDeleteShareFiles}
          onSignOut={handleSignOut}
          onDeleteAccount={handleDeleteAccount}
        />
      )}

      {route.page === 'download' && (
        <DownloadPage
          token={route.token}
          isDark={isDark}
          onToggleTheme={() => setIsDark((d) => !d)}
          isSignedIn={isSignedIn}
          onOpenSignIn={() => setSignInOpen(true)}
          onNavigateDashboard={() => navigate({ page: 'dashboard', tab: 'overview' })}
          onNavigateLanding={handleNavigateLanding}
          onDownloadRecorded={refreshSessionAndShares}
        />
      )}

      <SignInModal
        isOpen={signInOpen}
        appMode={appMode}
        googleOAuthEnabled={googleOAuthEnabled}
        onClose={() => setSignInOpen(false)}
        onPreviewSignIn={handlePreviewSignIn}
      />

      <LegalModal
        kind={legalModal}
        onClose={() => setLegalModal(null)}
      />
    </div>
  );
}
