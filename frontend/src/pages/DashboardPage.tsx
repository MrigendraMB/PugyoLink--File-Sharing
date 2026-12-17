import {
  Check,
  Clock,
  CloudUpload,
  Copy,
  ExternalLink,
  Folder,
  LayoutDashboard,
  Link2,
  Link2Off,
  LogOut,
  Moon,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Search,
  Settings as SettingsIcon,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { BrandLogo } from '../components/BrandLogo.tsx';
import { FileTypeIcon } from '../components/FileTypeIcon.tsx';
import { StatusBadge } from '../components/StatusBadge.tsx';
import type { ExpirationOption, ShareRecord, WorkspaceSettings } from '../types.ts';
import { formatBytes, formatExpirationLabel, formatRelativeExpiry, formatUploadDate } from '../utils/format.ts';

type DashboardTab = 'overview' | 'my-files' | 'shared-files' | 'settings';

interface DashboardPageProps {
  activeTab: DashboardTab;
  onChangeTab: (tab: DashboardTab) => void;
  isDark: boolean;
  onToggleTheme: () => void;
  isSignedIn: boolean;
  onOpenSignIn: () => void;
  shares: ShareRecord[];
  isLoading: boolean;
  settings: WorkspaceSettings;
  onSaveSettings: (updated: Partial<WorkspaceSettings>) => Promise<void>;
  onNavigateLanding: () => void;
  onNavigateUpload: () => void;
  onOpenShareLink: (token: string) => void;
  onUpdateShare: (
    shareId: string,
    patch: { expirationWindow?: ExpirationOption; regenerateToken?: boolean }
  ) => Promise<ShareRecord | null>;
  onRevokeShare: (shareId: string, restore?: boolean) => Promise<void>;
  onDeleteShareFiles: (fileIds: string[]) => Promise<void>;
  onSignOut: () => void;
  onDeleteAccount: () => Promise<void>;
}

export function DashboardPage({
  activeTab,
  onChangeTab,
  isDark,
  onToggleTheme,
  isSignedIn,
  onOpenSignIn,
  shares,
  isLoading,
  settings,
  onSaveSettings,
  onNavigateLanding,
  onNavigateUpload,
  onOpenShareLink,
  onUpdateShare,
  onRevokeShare,
  onDeleteShareFiles,
  onSignOut,
  onDeleteAccount,
}: DashboardPageProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | 'Active' | 'Protected' | 'Expiring' | 'Expired'>('All');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [editingShare, setEditingShare] = useState<ShareRecord | null>(null);
  const [editExpiration, setEditExpiration] = useState<ExpirationOption>('24h');
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);

  const [displayName, setDisplayName] = useState(settings.displayName);
  const [email, setEmail] = useState(settings.email);
  const [defaultExpiration, setDefaultExpiration] = useState<ExpirationOption>(settings.defaultExpiration);
  const [defaultLimit, setDefaultLimit] = useState<string>(
    settings.defaultDownloadLimit ? String(settings.defaultDownloadLimit) : ''
  );
  const [settingsSaved, setSettingsSaved] = useState(false);

  const menuContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDisplayName(settings.displayName);
    setEmail(settings.email);
    setDefaultExpiration(settings.defaultExpiration);
    setDefaultLimit(settings.defaultDownloadLimit ? String(settings.defaultDownloadLimit) : '');
  }, [settings]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setOpenMenuId(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const metrics = useMemo(() => {
    const activeShares = shares.filter((s) => s.status !== 'Expired' && s.status !== 'Revoked');
    const seenFiles = new Map<string, number>();
    for (const s of activeShares) {
      for (const f of s.files) {
        seenFiles.set(f.id, f.sizeBytes);
      }
    }
    const activeFilesCount = seenFiles.size;
    let totalStorage = 0;
    for (const sz of seenFiles.values()) totalStorage += sz;
    const totalDownloads = shares.reduce((acc, s) => acc + s.downloads, 0);
    const expiringSoon = shares.filter((s) => s.status === 'Expiring').length;

    return {
      activeFilesCount,
      totalStorage,
      totalDownloads,
      expiringSoon,
    };
  }, [shares]);

  const filteredShares = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return shares.filter((share) => {
      const matchesStatus =
        activeTab === 'my-files' && statusFilter !== 'All'
          ? share.status === statusFilter
          : true;
      const matchesSearch =
        !q ||
        share.tokenPrefix.toLowerCase().includes(q) ||
        share.files.some((f) => f.name.toLowerCase().includes(q));
      return matchesStatus && matchesSearch;
    });
  }, [shares, searchQuery, statusFilter, activeTab]);

  const visibleOverviewShares = useMemo(() => {
    return filteredShares.slice(0, 8);
  }, [filteredShares]);

  const effectiveDisplayName = isSignedIn ? settings.displayName : 'Guest Session';
  const effectiveEmail = isSignedIn ? settings.email : 'Temporary browser session';
  const firstName = effectiveDisplayName.split(' ')[0] || 'Alex';
  const initials =
    effectiveDisplayName
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || '')
      .join('') || 'GS';

  const copyRawTokenUrl = async (shareId: string, token: string) => {
    const url = `${window.location.origin}/s/${token}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Clipboard fallback
    }
    setCopiedId(shareId);
    window.setTimeout(() => {
      setCopiedId((prev) => (prev === shareId ? null : prev));
    }, 1200);
  };

  const handleCopyOrRegenerate = async (share: ShareRecord) => {
    if (share.shareToken) {
      await copyRawTokenUrl(share.id, share.shareToken);
      return;
    }
    const updated = await onUpdateShare(share.id, { regenerateToken: true });
    if (updated?.shareToken) {
      await copyRawTokenUrl(updated.id, updated.shareToken);
    }
  };

  const openEditExpiration = (share: ShareRecord) => {
    setEditingShare(share);
    setEditExpiration(share.expirationWindow);
    setOpenMenuId(null);
  };

  const handleConfirmExpiration = async () => {
    if (!editingShare) return;
    setIsSavingEdit(true);
    try {
      await onUpdateShare(editingShare.id, { expirationWindow: editExpiration });
      setEditingShare(null);
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleSettingsSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isSignedIn) return;
    const limitNum = defaultLimit.trim() && Number(defaultLimit) > 0 ? Math.floor(Number(defaultLimit)) : null;
    await onSaveSettings({
      displayName: displayName.trim() || 'Alex Mercer',
      email: email.trim() || 'alex@studio.io',
      defaultExpiration,
      defaultDownloadLimit: limitNum,
    });
    setSettingsSaved(true);
    window.setTimeout(() => setSettingsSaved(false), 1800);
  };

  const navItems: Array<{ id: DashboardTab; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'my-files', label: 'My Files', icon: Folder },
    { id: 'shared-files', label: 'Shared Files', icon: Link2 },
    { id: 'settings', label: 'Settings', icon: SettingsIcon },
  ];

  const renderShareTable = (rows: ShareRecord[], emptyMessage: string) => (
    <div
      ref={menuContainerRef}
      className="w-full overflow-x-auto border border-light-border dark:border-dark-border rounded-md bg-light-surface dark:bg-dark-surface"
    >
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="border-b border-light-border dark:border-dark-border bg-light-surface-secondary dark:bg-dark-surface-secondary">
            <th scope="col" className="py-2 px-4 font-label text-label-sm text-light-secondary-text dark:text-dark-secondary-text whitespace-nowrap">
              File
            </th>
            <th scope="col" className="py-2 px-3 font-label text-label-sm text-light-secondary-text dark:text-dark-secondary-text whitespace-nowrap">
              Size
            </th>
            <th scope="col" className="py-2 px-3 font-label text-label-sm text-light-secondary-text dark:text-dark-secondary-text whitespace-nowrap">
              Upload date
            </th>
            <th scope="col" className="py-2 px-3 font-label text-label-sm text-light-secondary-text dark:text-dark-secondary-text whitespace-nowrap">
              Expiration
            </th>
            <th scope="col" className="py-2 px-3 font-label text-label-sm text-light-secondary-text dark:text-dark-secondary-text text-right whitespace-nowrap">
              Downloads
            </th>
            <th scope="col" className="py-2 px-3 font-label text-label-sm text-light-secondary-text dark:text-dark-secondary-text whitespace-nowrap">
              Status
            </th>
            <th scope="col" className="py-2 px-4 font-label text-label-sm text-light-secondary-text dark:text-dark-secondary-text text-right whitespace-nowrap">
              Actions
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-light-border dark:divide-dark-border">
          {isLoading ? (
            Array.from({ length: 4 }).map((_, idx) => (
              <tr key={idx}>
                <td className="py-3 px-4" colSpan={7}>
                  <div className="h-5 w-full rounded bg-light-surface-secondary dark:bg-dark-surface-secondary animate-pulse" />
                </td>
              </tr>
            ))
          ) : rows.length === 0 ? (
            <tr>
              <td colSpan={7} className="py-8 px-4 text-center">
                <div className="flex flex-col items-center gap-3">
                  <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
                    {emptyMessage}
                  </p>
                  <button
                    type="button"
                    onClick={onNavigateUpload}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-md hover:opacity-90 transition-opacity duration-state-change cursor-pointer"
                  >
                    <CloudUpload className="w-4 h-4" aria-hidden="true" />
                    <span>Upload files</span>
                  </button>
                </div>
              </td>
            </tr>
          ) : (
            rows.map((share) => {
              const primaryFile = share.files[0];
              const extraCount = share.files.length - 1;
              const isInactive = share.status === 'Expired' || share.status === 'Revoked';
              const isCopied = copiedId === share.id;
              const isMenuOpen = openMenuId === share.id;

              return (
                <tr
                  key={share.id}
                  className="hover:bg-light-surface-secondary dark:hover:bg-dark-surface-secondary transition-colors duration-state-change"
                >
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileTypeIcon
                        filename={primaryFile?.name || 'file'}
                        mimeType={primaryFile?.mimeType}
                        className="w-[18px] h-[18px] text-light-secondary-text dark:text-dark-secondary-text shrink-0"
                      />
                      <div className="flex items-center gap-1 min-w-0">
                        <button
                          type="button"
                          onClick={() => {
                            if (share.shareToken) {
                              onOpenShareLink(share.shareToken);
                            } else {
                              handleCopyOrRegenerate(share);
                            }
                          }}
                          className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface hover:text-light-primary dark:hover:text-dark-primary truncate text-left cursor-pointer"
                        >
                          {primaryFile?.name || `${share.tokenPrefix}••••`}
                        </button>
                        {extraCount > 0 && (
                          <span className="font-mono text-mono-sm text-light-muted dark:text-dark-muted shrink-0">
                            +{extraCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-3 whitespace-nowrap">
                    <span className="font-mono text-mono-sm text-light-secondary-text dark:text-dark-secondary-text tabular-nums">
                      {formatBytes(share.totalSizeBytes)}
                    </span>
                  </td>
                  <td className="py-3 px-3 whitespace-nowrap">
                    <span className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text tabular-nums">
                      {formatUploadDate(share.createdAt)}
                    </span>
                  </td>
                  <td className="py-3 px-3 whitespace-nowrap">
                    <span
                      className={`font-body text-body-sm tabular-nums ${
                        isInactive
                          ? 'text-light-secondary-text dark:text-dark-muted'
                          : 'text-light-secondary-text dark:text-dark-secondary-text'
                      }`}
                    >
                      {formatRelativeExpiry(share.expiresAt, share.revoked)}
                    </span>
                  </td>
                  <td className="py-3 px-3 text-right whitespace-nowrap">
                    <span className="font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface tabular-nums">
                      {share.downloads}
                      {share.downloadLimit ? ` / ${share.downloadLimit}` : ''}
                    </span>
                  </td>
                  <td className="py-3 px-3 whitespace-nowrap">
                    <StatusBadge status={share.status} />
                  </td>
                  <td className="py-3 px-4 text-right relative whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      {!isInactive && (
                        <button
                          type="button"
                          onClick={() => handleCopyOrRegenerate(share)}
                          aria-label={
                            share.shareToken
                              ? `Copy link for ${primaryFile?.name || share.tokenPrefix}`
                              : `Regenerate and copy link for ${primaryFile?.name || share.tokenPrefix}`
                          }
                          className="p-1 rounded text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface hover:bg-light-surface dark:hover:bg-dark-surface cursor-pointer"
                        >
                          {isCopied ? <Check className="w-4 h-4 text-light-success dark:text-dark-success" /> : <Copy className="w-4 h-4" />}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setOpenMenuId(isMenuOpen ? null : share.id)}
                        aria-label={`More actions for ${primaryFile?.name || share.tokenPrefix}`}
                        aria-expanded={isMenuOpen}
                        className="p-1 rounded text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface hover:bg-light-surface dark:hover:bg-dark-surface cursor-pointer"
                      >
                        <MoreHorizontal className="w-4 h-4" />
                      </button>
                    </div>

                    {isMenuOpen && (
                      <div className="absolute right-4 top-12 z-30 w-52 rounded-md border border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface py-1 text-left shadow-sm">
                        {share.shareToken ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                handleCopyOrRegenerate(share);
                                setOpenMenuId(null);
                              }}
                              className="w-full px-3 py-2 flex items-center gap-2 text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-secondary dark:hover:bg-dark-surface-secondary font-label text-label-sm cursor-pointer"
                            >
                              <Copy className="w-3.5 h-3.5 text-light-secondary-text dark:text-dark-secondary-text" aria-hidden="true" />
                              <span>Copy link</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuId(null);
                                if (share.shareToken) onOpenShareLink(share.shareToken);
                              }}
                              className="w-full px-3 py-2 flex items-center gap-2 text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-secondary dark:hover:bg-dark-surface-secondary font-label text-label-sm cursor-pointer"
                            >
                              <ExternalLink className="w-3.5 h-3.5 text-light-secondary-text dark:text-dark-secondary-text" aria-hidden="true" />
                              <span>Open link</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={async () => {
                              setOpenMenuId(null);
                              await handleCopyOrRegenerate(share);
                            }}
                            className="w-full px-3 py-2 flex items-center gap-2 text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-secondary dark:hover:bg-dark-surface-secondary font-label text-label-sm cursor-pointer"
                          >
                            <RefreshCw className="w-3.5 h-3.5 text-light-secondary-text dark:text-dark-secondary-text" aria-hidden="true" />
                            <span>Regenerate &amp; copy link</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEditExpiration(share)}
                          className="w-full px-3 py-2 flex items-center gap-2 text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-secondary dark:hover:bg-dark-surface-secondary font-label text-label-sm cursor-pointer"
                        >
                          <Clock className="w-3.5 h-3.5 text-light-secondary-text dark:text-dark-secondary-text" aria-hidden="true" />
                          <span>Edit expiration</span>
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            setOpenMenuId(null);
                            await onRevokeShare(share.id, share.revoked);
                          }}
                          className="w-full px-3 py-2 flex items-center gap-2 text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-secondary dark:hover:bg-dark-surface-secondary font-label text-label-sm cursor-pointer"
                        >
                          {share.revoked ? (
                            <>
                              <RotateCcw className="w-3.5 h-3.5 text-light-secondary-text dark:text-dark-secondary-text" aria-hidden="true" />
                              <span>Restore access</span>
                            </>
                          ) : (
                            <>
                              <Link2Off className="w-3.5 h-3.5 text-light-secondary-text dark:text-dark-secondary-text" aria-hidden="true" />
                              <span>Revoke access</span>
                            </>
                          )}
                        </button>
                        <div className="my-1 border-t border-light-border dark:border-dark-border" />
                        <button
                          type="button"
                          onClick={async () => {
                            setOpenMenuId(null);
                            await onDeleteShareFiles(share.files.map((f) => f.id));
                          }}
                          className="w-full px-3 py-2 flex items-center gap-2 text-light-error dark:text-dark-error hover:bg-light-surface-secondary dark:hover:bg-dark-surface-secondary font-label text-label-sm cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Delete {share.files.length > 1 ? 'files' : 'file'}</span>
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col md:flex-row">
      {/* Mobile Header */}
      <header className="md:hidden border-b border-light-border dark:border-dark-border bg-light-surface-secondary dark:bg-dark-surface-secondary px-4 py-3 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onNavigateLanding}
            className="inline-flex items-center gap-2 text-light-on-surface dark:text-dark-on-surface cursor-pointer"
          >
            <BrandLogo size={20} />
            <span className="font-headline text-headline-sm">PugyoLink</span>
          </button>
          <div className="flex items-center gap-2">
            {!isSignedIn && (
              <button
                type="button"
                onClick={onOpenSignIn}
                className="px-3 py-1 rounded border border-light-border dark:border-dark-border font-label text-label-sm text-light-on-surface dark:text-dark-on-surface cursor-pointer"
              >
                Sign in
              </button>
            )}
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle color theme"
              className="p-1 rounded text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface cursor-pointer"
            >
              {isDark ? <Sun className="w-[18px] h-[18px]" /> : <Moon className="w-[18px] h-[18px]" />}
            </button>
          </div>
        </div>
        <nav aria-label="Dashboard mobile" className="flex items-center gap-1 overflow-x-auto">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeTab(item.id)}
                className={`px-3 py-1 rounded font-label text-label-sm whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface border border-light-border dark:border-dark-border'
                    : 'text-light-secondary-text dark:text-dark-secondary-text'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Compact Sidebar */}
      <aside className="hidden md:flex w-56 shrink-0 min-h-screen border-r border-light-border dark:border-dark-border bg-light-surface-secondary dark:bg-dark-surface-secondary flex-col justify-between">
        <div className="flex flex-col gap-6 p-4">
          <button
            type="button"
            onClick={onNavigateLanding}
            className="inline-flex items-center gap-2 px-2 text-light-on-surface dark:text-dark-on-surface cursor-pointer text-left"
          >
            <BrandLogo size={20} />
            <span className="font-headline text-headline-sm">PugyoLink</span>
          </button>

          <nav aria-label="Dashboard" className="flex flex-col gap-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => onChangeTab(item.id)}
                  className={`flex items-center gap-3 px-3 py-2 rounded font-label text-label-md transition-colors duration-state-change cursor-pointer text-left ${
                    active
                      ? 'bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface border border-light-border dark:border-dark-border'
                      : 'text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface hover:bg-light-surface dark:hover:bg-dark-surface'
                  }`}
                >
                  <Icon
                    className={`w-[18px] h-[18px] shrink-0 ${
                      active ? 'text-light-primary dark:text-dark-primary' : ''
                    }`}
                    aria-hidden="true"
                  />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-4 border-t border-light-border dark:border-dark-border flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-full bg-light-surface dark:bg-dark-surface border border-light-border dark:border-dark-border flex items-center justify-center shrink-0">
              <span className="font-label text-label-sm text-light-on-surface dark:text-dark-on-surface">
                {initials}
              </span>
            </div>
            <div className="flex flex-col min-w-0">
              <span className="font-label text-label-sm text-light-on-surface dark:text-dark-on-surface truncate">
                {effectiveDisplayName}
              </span>
              <span className="font-body text-body-sm text-light-on-surface-secondary dark:text-dark-muted truncate">
                {effectiveEmail}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle color theme"
            className="inline-flex items-center justify-center p-1 rounded text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface hover:bg-light-surface dark:hover:bg-dark-surface transition-colors duration-state-change shrink-0 cursor-pointer"
          >
            {isDark ? <Sun className="w-[18px] h-[18px]" aria-hidden="true" /> : <Moon className="w-[18px] h-[18px]" aria-hidden="true" />}
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 px-4 sm:px-8 py-8 max-w-5xl flex flex-col gap-8">
        {/* OVERVIEW TAB */}
        {activeTab === 'overview' && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-col gap-1">
                <h1 className="font-headline text-headline-md text-light-on-background dark:text-dark-on-background">
                  {isSignedIn ? `Welcome back, ${firstName}` : 'Your active transfers'}
                </h1>
                <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
                  {isSignedIn
                    ? 'Your active temporary links and recent uploads.'
                    : 'Guest session uploads in this browser. Sign in to sync across devices.'}
                </p>
              </div>

              <div className="flex items-center gap-2">
                {!isSignedIn && (
                  <button
                    type="button"
                    onClick={onOpenSignIn}
                    className="inline-flex items-center justify-center px-4 py-2 rounded border border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface-secondary text-light-on-surface dark:text-dark-on-surface font-label text-label-md hover:bg-light-surface-secondary dark:hover:bg-dark-surface cursor-pointer whitespace-nowrap"
                  >
                    Sign in
                  </button>
                )}
                <button
                  type="button"
                  onClick={onNavigateUpload}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-md hover:opacity-90 transition-opacity duration-state-change shrink-0 whitespace-nowrap cursor-pointer"
                >
                  <CloudUpload className="w-[18px] h-[18px]" aria-hidden="true" />
                  <span>Upload files</span>
                </button>
              </div>
            </div>

            <section
              aria-label="Storage and link summary"
              className="grid grid-cols-2 sm:grid-cols-4 border border-light-border dark:border-dark-border rounded-md bg-light-surface dark:bg-dark-surface divide-y sm:divide-y-0 sm:divide-x divide-light-border dark:divide-dark-border"
            >
              <div className="px-4 py-3 flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-secondary-text dark:text-dark-secondary-text">
                  Active files
                </span>
                <span className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface tabular-nums">
                  {metrics.activeFilesCount}
                </span>
              </div>
              <div className="px-4 py-3 flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-secondary-text dark:text-dark-secondary-text">
                  Storage occupied
                </span>
                <span className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface tabular-nums">
                  {formatBytes(metrics.totalStorage)}
                </span>
              </div>
              <div className="px-4 py-3 flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-secondary-text dark:text-dark-secondary-text">
                  Total downloads
                </span>
                <span className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface tabular-nums">
                  {metrics.totalDownloads}
                </span>
              </div>
              <div className="px-4 py-3 flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-secondary-text dark:text-dark-secondary-text">
                  Files expiring soon
                </span>
                <span className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface tabular-nums">
                  {metrics.expiringSoon}
                </span>
              </div>
            </section>

            <section className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-4">
                  <h2 className="font-headline text-headline-sm text-light-on-background dark:text-dark-on-background">
                    Recent files
                  </h2>
                  <button
                    type="button"
                    onClick={() => onChangeTab('my-files')}
                    className="font-label text-label-md text-light-primary dark:text-dark-primary hover:underline cursor-pointer whitespace-nowrap"
                  >
                    View all files
                  </button>
                </div>
                <div className="relative flex items-center w-64">
                  <Search
                    aria-hidden="true"
                    className="w-4 h-4 text-light-muted dark:text-dark-muted absolute left-3 pointer-events-none"
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    aria-label="Filter recent files"
                    placeholder="Filter files..."
                    className="w-full pl-9 pr-3 py-1.5 rounded border border-light-border bg-light-surface text-light-on-surface placeholder:text-light-muted dark:border-dark-border dark:bg-dark-surface dark:text-dark-on-surface dark:placeholder:text-dark-muted font-body text-body-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-light-primary dark:focus-visible:ring-dark-primary focus:border-light-primary dark:focus:border-dark-primary"
                  />
                </div>
              </div>

              {renderShareTable(
                visibleOverviewShares,
                searchQuery ? 'No files match your filter.' : 'No uploaded files yet.'
              )}
            </section>
          </>
        )}

        {/* MY FILES TAB */}
        {activeTab === 'my-files' && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-col gap-1">
                <h1 className="font-headline text-headline-md text-light-on-background dark:text-dark-on-background">
                  My Files
                </h1>
                <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text tabular-nums">
                  {shares.length} total {shares.length === 1 ? 'transfer' : 'transfers'} · {formatBytes(shares.reduce((a, s) => a + s.totalSizeBytes, 0))} total
                </p>
              </div>
              <button
                type="button"
                onClick={onNavigateUpload}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-md hover:opacity-90 transition-opacity duration-state-change shrink-0 whitespace-nowrap cursor-pointer"
              >
                <CloudUpload className="w-[18px] h-[18px]" aria-hidden="true" />
                <span>Upload files</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex p-1 rounded border border-light-border dark:border-dark-border bg-light-surface-secondary dark:bg-dark-surface-secondary gap-1 overflow-x-auto">
                {(['All', 'Active', 'Protected', 'Expiring', 'Expired'] as const).map((status) => {
                  const active = statusFilter === status;
                  return (
                    <button
                      key={status}
                      type="button"
                      onClick={() => setStatusFilter(status)}
                      className={`px-3 py-1 rounded-sm font-label text-label-sm whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-state-change ${
                        active
                          ? 'bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface border border-light-border dark:border-dark-border'
                          : 'text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface'
                      }`}
                    >
                      {status}
                    </button>
                  );
                })}
              </div>

              <div className="relative flex items-center w-64">
                <Search
                  aria-hidden="true"
                  className="w-4 h-4 text-light-muted dark:text-dark-muted absolute left-3 pointer-events-none"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  aria-label="Search all files"
                  placeholder="Filter files..."
                  className="w-full pl-9 pr-3 py-1.5 rounded border border-light-border bg-light-surface text-light-on-surface placeholder:text-light-muted dark:border-dark-border dark:bg-dark-surface dark:text-dark-on-surface dark:placeholder:text-dark-muted font-body text-body-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-light-primary dark:focus-visible:ring-dark-primary focus:border-light-primary dark:focus:border-dark-primary"
                />
              </div>
            </div>

            {renderShareTable(filteredShares, 'No files match the current filter.')}
          </>
        )}

        {/* SHARED FILES TAB */}
        {activeTab === 'shared-files' && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-col gap-1">
                <h1 className="font-headline text-headline-md text-light-on-background dark:text-dark-on-background">
                  Shared Files
                </h1>
                <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
                  Inspect active link URLs, password protection, and download caps.
                </p>
              </div>
              <button
                type="button"
                onClick={onNavigateUpload}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-md hover:opacity-90 transition-opacity duration-state-change shrink-0 whitespace-nowrap cursor-pointer"
              >
                <CloudUpload className="w-[18px] h-[18px]" aria-hidden="true" />
                <span>New share link</span>
              </button>
            </div>

            <div className="border border-light-border dark:border-dark-border rounded-md bg-light-surface dark:bg-dark-surface divide-y divide-light-border dark:divide-dark-border">
              {shares.length === 0 ? (
                <div className="p-8 text-center font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
                  No shared links created yet.
                </div>
              ) : (
                shares.map((share) => {
                  const isCopied = copiedId === share.id;
                  const displayPath = share.shareToken ? `/s/${share.shareToken}` : `/s/${share.tokenPrefix}••••`;
                  return (
                    <div
                      key={share.id}
                      className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-light-surface-secondary dark:hover:bg-dark-surface-secondary transition-colors duration-state-change"
                    >
                      <div className="flex flex-col gap-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface truncate">
                            {share.files.map((f) => f.name).join(', ')}
                          </span>
                          <StatusBadge status={share.status} />
                        </div>
                        <div className="flex items-center gap-2 font-mono text-mono-sm text-light-secondary-text dark:text-dark-secondary-text tabular-nums flex-wrap">
                          <span>{displayPath}</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatRelativeExpiry(share.expiresAt, share.revoked)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{share.hasPassword ? 'Password protected' : 'No password'}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {share.downloads}
                            {share.downloadLimit ? ` / ${share.downloadLimit}` : ''} downloads
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleCopyOrRegenerate(share)}
                          className="inline-flex items-center gap-1 px-3 py-1 rounded border border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface-secondary text-light-on-surface dark:text-dark-on-surface font-label text-label-sm hover:bg-light-surface-secondary dark:hover:bg-dark-surface cursor-pointer whitespace-nowrap"
                        >
                          {isCopied ? (
                            <Check className="w-3.5 h-3.5 text-light-success dark:text-dark-success" />
                          ) : share.shareToken ? (
                            <Copy className="w-3.5 h-3.5" />
                          ) : (
                            <RefreshCw className="w-3.5 h-3.5" />
                          )}
                          <span>{isCopied ? 'Copied' : share.shareToken ? 'Copy link' : 'Regenerate & copy'}</span>
                        </button>
                        {share.shareToken && (
                          <button
                            type="button"
                            onClick={() => share.shareToken && onOpenShareLink(share.shareToken)}
                            className="inline-flex items-center gap-1 px-3 py-1 rounded border border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface-secondary text-light-on-surface dark:text-dark-on-surface font-label text-label-sm hover:bg-light-surface-secondary dark:hover:bg-dark-surface cursor-pointer whitespace-nowrap"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>Open</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onRevokeShare(share.id, share.revoked)}
                          className="inline-flex items-center gap-1 px-3 py-1 rounded border border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface-secondary text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface font-label text-label-sm cursor-pointer whitespace-nowrap"
                        >
                          {share.revoked ? 'Restore' : 'Revoke'}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}

        {/* SETTINGS TAB */}
        {activeTab === 'settings' && (
          <>
            <div className="flex flex-col gap-1">
              <h1 className="font-headline text-headline-md text-light-on-background dark:text-dark-on-background">
                Settings
              </h1>
              <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
                Configure your workspace identity and default link expiration behavior.
              </p>
            </div>

            {!isSignedIn ? (
              <div className="max-w-2xl border border-light-border dark:border-dark-border rounded-md bg-light-surface dark:bg-dark-surface p-6 flex flex-col gap-4">
                <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
                  You are currently using a temporary guest session. Sign in to save workspace preferences, keep files across devices, and get increased storage quota.
                </p>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={onOpenSignIn}
                    className="px-4 py-2 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-md hover:opacity-90 cursor-pointer"
                  >
                    Sign in
                  </button>
                </div>
              </div>
            ) : (
              <form
                onSubmit={handleSettingsSubmit}
                className="max-w-2xl border border-light-border dark:border-dark-border rounded-md bg-light-surface dark:bg-dark-surface p-6 flex flex-col gap-4"
              >
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <label className="flex flex-col gap-1">
                    <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">
                      Display name
                    </span>
                    <input
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      className="w-full px-3 py-2 rounded border border-light-border bg-light-surface text-light-on-surface dark:border-dark-border dark:bg-dark-surface-secondary dark:text-dark-on-surface font-body text-body-md focus:outline-none focus-visible:ring-2 focus-visible:ring-light-primary dark:focus-visible:ring-dark-primary focus:border-light-primary dark:focus:border-dark-primary"
                    />
                  </label>

                  <label className="flex flex-col gap-1">
                    <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">
                      Email address
                    </span>
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full px-3 py-2 rounded border border-light-border bg-light-surface text-light-on-surface dark:border-dark-border dark:bg-dark-surface-secondary dark:text-dark-on-surface font-body text-body-md focus:outline-none focus-visible:ring-2 focus-visible:ring-light-primary dark:focus-visible:ring-dark-primary focus:border-light-primary dark:focus:border-dark-primary"
                    />
                  </label>
                </div>

                <div className="flex flex-col gap-1">
                  <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">
                    Default link expiration
                  </span>
                  <div
                    className="grid grid-cols-3 border border-light-border dark:border-dark-border rounded overflow-hidden bg-light-surface-secondary dark:bg-dark-surface-secondary max-w-md"
                    role="radiogroup"
                    aria-label="Default link expiration"
                  >
                    {(['24h', '48h', '7d'] as const).map((opt, idx) => {
                      const active = defaultExpiration === opt;
                      return (
                        <button
                          key={opt}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => setDefaultExpiration(opt)}
                          className={`py-2 px-3 font-label text-label-sm cursor-pointer transition-colors duration-state-change ${
                            idx < 2 ? 'border-r border-light-border dark:border-dark-border' : ''
                          } ${
                            active
                              ? 'bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface'
                              : 'text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface'
                          }`}
                        >
                          {formatExpirationLabel(opt)}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label className="flex flex-col gap-1 max-w-xs">
                  <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">
                    Default download limit (optional)
                  </span>
                  <input
                    type="number"
                    min={1}
                    value={defaultLimit}
                    onChange={(e) => setDefaultLimit(e.target.value)}
                    placeholder="Unlimited"
                    className="w-full px-3 py-2 rounded border border-light-border bg-light-surface text-light-on-surface placeholder:text-light-muted dark:border-dark-border dark:bg-dark-surface-secondary dark:text-dark-on-surface dark:placeholder:text-dark-muted font-body text-body-md tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-light-primary dark:focus-visible:ring-dark-primary focus:border-light-primary dark:focus:border-dark-primary"
                  />
                </label>

                <div className="pt-3 border-t border-light-border dark:border-dark-border flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      onClick={onSignOut}
                      className="inline-flex items-center gap-1.5 font-label text-label-md text-light-secondary-text dark:text-dark-secondary-text hover:text-light-error dark:hover:text-dark-error transition-colors duration-state-change cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" aria-hidden="true" />
                      <span>Sign out</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteAccount(true)}
                      className="inline-flex items-center gap-1.5 font-label text-label-sm text-light-error dark:text-dark-error hover:underline cursor-pointer"
                    >
                      <span>Delete account</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-3">
                    {settingsSaved && (
                      <span className="font-label text-label-sm text-light-success dark:text-dark-success">
                        Preferences saved
                      </span>
                    )}
                    <button
                      type="submit"
                      className="px-4 py-2 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-md hover:opacity-90 transition-opacity duration-state-change cursor-pointer"
                    >
                      Save preferences
                    </button>
                  </div>
                </div>
              </form>
            )}
          </>
        )}
      </main>

      {/* Edit Expiration Modal */}
      {editingShare && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-exp-title"
        >
          <div className="w-full max-w-sm rounded-md border border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface p-6 flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-1 min-w-0">
                <h2 id="edit-exp-title" className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface">
                  Edit expiration
                </h2>
                <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text truncate">
                  {editingShare.files[0]?.name || `${editingShare.tokenPrefix}••••`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingShare(null)}
                aria-label="Close modal"
                className="p-1 rounded text-light-muted dark:text-dark-muted hover:text-light-on-surface dark:hover:text-dark-on-surface cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 border border-light-border dark:border-dark-border rounded overflow-hidden bg-light-surface-secondary dark:bg-dark-surface-secondary">
              {(['24h', '48h', '7d'] as const).map((opt, idx) => {
                const active = editExpiration === opt;
                return (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setEditExpiration(opt)}
                    className={`py-2 px-3 font-label text-label-sm cursor-pointer ${
                      idx < 2 ? 'border-r border-light-border dark:border-dark-border' : ''
                    } ${
                      active
                        ? 'bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface'
                        : 'text-light-secondary-text dark:text-dark-secondary-text'
                    }`}
                  >
                    {formatExpirationLabel(opt)}
                  </button>
                );
              })}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingShare(null)}
                className="px-4 py-2 rounded border border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface-secondary text-light-on-surface dark:text-dark-on-surface font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSavingEdit}
                onClick={handleConfirmExpiration}
                className="px-4 py-2 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-md hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {isSavingEdit ? 'Updating…' : 'Update window'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Account Confirmation Modal */}
      {confirmDeleteAccount && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="del-acc-title"
        >
          <div className="w-full max-w-sm rounded-md border border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface p-6 flex flex-col gap-4">
            <h2 id="del-acc-title" className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface">
              Delete account?
            </h2>
            <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
              This permanently revokes all active share links and removes your uploaded files from storage.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteAccount(false)}
                className="px-4 py-2 rounded border border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface-secondary text-light-on-surface dark:text-dark-on-surface font-label text-label-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeletingAccount}
                onClick={async () => {
                  setIsDeletingAccount(true);
                  try {
                    await onDeleteAccount();
                    setConfirmDeleteAccount(false);
                  } finally {
                    setIsDeletingAccount(false);
                  }
                }}
                className="px-4 py-2 rounded bg-light-error text-white font-label text-label-md hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {isDeletingAccount ? 'Deleting…' : 'Delete permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
