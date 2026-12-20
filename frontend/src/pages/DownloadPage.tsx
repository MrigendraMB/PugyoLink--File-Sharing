import { AlertCircle, ArrowLeft, Download, Lock } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FileTypeIcon } from '../components/FileTypeIcon.tsx';
import { PublicHeader } from '../components/PublicHeader.tsx';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { ApiError, authorizeDownload, getPublicShare, verifySharePassword } from '../services/api.ts';
import { DownloadCoordinator } from '../services/downloadCoordinator.ts';
import type { PublicShareView } from '../types.ts';
import { formatBytes, formatExpiryFull } from '../utils/format.ts';

interface DownloadPageProps {
  token: string;
  isDark: boolean;
  onToggleTheme: () => void;
  isSignedIn: boolean;
  onOpenSignIn: () => void;
  onNavigateDashboard: () => void;
  onNavigateLanding: (anchor?: 'how-it-works' | 'features') => void;
  onDownloadRecorded: () => void;
}

export function DownloadPage({
  token,
  isDark,
  onToggleTheme,
  isSignedIn,
  onOpenSignIn,
  onNavigateDashboard,
  onNavigateLanding,
  onDownloadRecorded,
}: DownloadPageProps) {
  const [share, setShare] = useState<PublicShareView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [unlockToken, setUnlockToken] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const downloadCoordinatorRef = useRef<DownloadCoordinator | null>(null);
  if (!downloadCoordinatorRef.current) {
    downloadCoordinatorRef.current = new DownloadCoordinator();
  }

  const fetchShare = async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const data = await getPublicShare(token);
      setShare(data);
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'This link could not be found.');
        setShare(null);
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    downloadCoordinatorRef.current?.reset();
    setUnlockToken(null);
    setPassword('');
    setPasswordError(null);
    setDownloadError(null);
    fetchShare(false);
  }, [token]);

  const handleVerifyPassword = async (e: FormEvent) => {
    e.preventDefault();
    setVerifying(true);
    setPasswordError(null);
    try {
      const res = await verifySharePassword(token, password);
      setUnlockToken(res.unlockToken);
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : 'Incorrect password.');
    } finally {
      setVerifying(false);
    }
  };

  const handleDownloadFile = async (fileId: string, filename: string) => {
    const coordinator = downloadCoordinatorRef.current!;
    if (coordinator.isInFlight(fileId)) {
      return;
    }

    setDownloadError(null);
    setDownloadingId(fileId);

    try {
      const outcome = await coordinator.authorize(fileId, (idempotencyKey) =>
        authorizeDownload({
          token,
          fileId,
          idempotencyKey,
          unlockToken,
        })
      );

      if (outcome.status === 'ignored') {
        return;
      }

      const auth = outcome.result;
      const anchor = document.createElement('a');
      anchor.href = auth.downloadUrl;
      anchor.download = filename;
      anchor.rel = 'noopener noreferrer';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();

      window.setTimeout(() => {
        fetchShare(true);
        onDownloadRecorded();
      }, 350);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PASSWORD_REQUIRED') {
        setUnlockToken(null);
      }
      setDownloadError(err instanceof Error ? err.message : 'Unable to start download.');
    } finally {
      setDownloadingId(null);
    }
  };

  const isUnavailable = share && (share.status === 'Expired' || share.status === 'Revoked');
  const needsPassword = Boolean(share && share.hasPassword && !unlockToken && !isUnavailable);

  return (
    <div className="min-h-screen flex flex-col">
      <PublicHeader
        isDark={isDark}
        onToggleTheme={onToggleTheme}
        isSignedIn={isSignedIn}
        onNavigateLanding={onNavigateLanding}
        onOpenSignIn={onOpenSignIn}
        onNavigateDashboard={onNavigateDashboard}
      />

      <main className="flex-1 max-w-2xl w-full mx-auto px-6 py-12 flex flex-col gap-6">
        <div>
          <button
            type="button"
            onClick={() => onNavigateLanding()}
            className="inline-flex items-center gap-1.5 font-label text-label-md text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>Back to PugyoLink</span>
          </button>
        </div>

        {loading && (
          <div className="border border-light-border dark:border-dark-border rounded-md bg-light-surface dark:bg-dark-surface p-6 flex flex-col gap-3">
            <div className="h-6 w-48 rounded bg-light-surface-secondary dark:bg-dark-surface-secondary animate-pulse" />
            <div className="h-4 w-72 rounded bg-light-surface-secondary dark:bg-dark-surface-secondary animate-pulse" />
            <div className="h-16 w-full rounded bg-light-surface-secondary dark:bg-dark-surface-secondary animate-pulse" />
          </div>
        )}

        {!loading && error && (
          <div className="border border-light-border dark:border-dark-border rounded-md bg-light-surface dark:bg-dark-surface p-6 flex flex-col gap-3">
            <div className="flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-light-error dark:text-dark-error shrink-0 mt-1" aria-hidden="true" />
              <div className="flex flex-col gap-1">
                <h1 className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface">
                  Link unavailable
                </h1>
                <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
                  {error}
                </p>
              </div>
            </div>
            <div>
              <button
                type="button"
                onClick={() => onNavigateLanding()}
                className="px-4 py-2 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-md hover:opacity-90 cursor-pointer"
              >
                Send a file
              </button>
            </div>
          </div>
        )}

        {!loading && share && isUnavailable && (
          <div className="border border-light-border dark:border-dark-border rounded-md bg-light-surface dark:bg-dark-surface p-6 flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <h1 className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface">
                  This transfer is no longer active
                </h1>
                <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
                  {share.revoked
                    ? 'Access to this share link was revoked by the sender.'
                    : share.downloadLimit && share.downloads >= share.downloadLimit
                      ? 'The maximum download limit for this share has been reached.'
                      : 'The expiration window for this share has passed and files are no longer downloadable.'}
                </p>
              </div>
              <StatusBadge status={share.status} />
            </div>
            <div>
              <button
                type="button"
                onClick={() => onNavigateLanding()}
                className="px-4 py-2 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-md hover:opacity-90 cursor-pointer"
              >
                Share new files
              </button>
            </div>
          </div>
        )}

        {!loading && share && needsPassword && (
          <form
            onSubmit={handleVerifyPassword}
            className="border border-light-border dark:border-dark-border rounded-md bg-light-surface dark:bg-dark-surface p-6 flex flex-col gap-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <Lock className="w-5 h-5 text-light-primary dark:text-dark-primary mt-1 shrink-0" aria-hidden="true" />
                <div className="flex flex-col gap-1">
                  <h1 className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface">
                    Password required
                  </h1>
                  <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text tabular-nums">
                    {share.files.length} {share.files.length === 1 ? 'file' : 'files'} ({formatBytes(share.totalSizeBytes)}) · Enter the sender&apos;s password to download.
                  </p>
                </div>
              </div>
              <StatusBadge status="Protected" />
            </div>

            <label className="flex flex-col gap-1">
              <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">
                Password
              </span>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full px-3 py-2 rounded border border-light-border bg-light-surface text-light-on-surface placeholder:text-light-muted dark:border-dark-border dark:bg-dark-surface-secondary dark:text-dark-on-surface dark:placeholder:text-dark-muted font-body text-body-md focus:outline-none focus-visible:ring-2 focus-visible:ring-light-primary dark:focus-visible:ring-dark-primary focus:border-light-primary dark:focus:border-dark-primary"
              />
            </label>

            {passwordError && (
              <p role="alert" className="font-body text-body-sm text-light-error dark:text-dark-error">
                {passwordError}
              </p>
            )}

            <div className="flex items-center justify-end gap-3">
              <button
                type="submit"
                disabled={verifying}
                className="px-4 py-2 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-md hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {verifying ? 'Verifying…' : 'Unlock files'}
              </button>
            </div>
          </form>
        )}

        {!loading && share && !isUnavailable && !needsPassword && (
          <section className="border border-light-border dark:border-dark-border rounded-md bg-light-surface dark:bg-dark-surface overflow-hidden">
            <div className="p-6 border-b border-light-border dark:border-dark-border flex flex-wrap items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <h1 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface">
                  Ready to download
                </h1>
                <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text tabular-nums">
                  {share.files.length} {share.files.length === 1 ? 'file' : 'files'} ({formatBytes(share.totalSizeBytes)}) · Expires {formatExpiryFull(share.expiresAt)}
                </p>
              </div>
              <StatusBadge status={share.status} />
            </div>

            {downloadError && (
              <div
                role="alert"
                className="px-6 py-3 border-b border-light-border dark:border-dark-border text-light-error dark:text-dark-error font-body text-body-sm"
              >
                {downloadError}
              </div>
            )}

            <ul className="divide-y divide-light-border dark:divide-dark-border">
              {share.files.map((file) => (
                <li key={file.id} className="px-6 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <FileTypeIcon
                      filename={file.name}
                      mimeType={file.mimeType}
                      className="w-5 h-5 text-light-secondary-text dark:text-dark-secondary-text shrink-0"
                    />
                    <div className="flex flex-col min-w-0">
                      <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface truncate">
                        {file.name}
                      </span>
                      <span className="font-mono text-mono-sm text-light-secondary-text dark:text-dark-secondary-text tabular-nums">
                        {formatBytes(file.sizeBytes)} · {file.extension}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={downloadingId === file.id}
                    onClick={() => handleDownloadFile(file.id, file.name)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-sm hover:opacity-90 disabled:opacity-50 transition-opacity duration-state-change shrink-0 whitespace-nowrap cursor-pointer"
                  >
                    <Download className="w-4 h-4" aria-hidden="true" />
                    <span>{downloadingId === file.id ? 'Preparing…' : 'Download'}</span>
                  </button>
                </li>
              ))}
            </ul>

            <div className="px-6 py-3 border-t border-light-border dark:border-dark-border bg-light-surface-secondary dark:bg-dark-surface-secondary flex flex-wrap items-center justify-between gap-3">
              <span className="font-mono text-mono-sm text-light-secondary-text dark:text-dark-secondary-text tabular-nums">
                Link: {share.tokenPrefix}••••
                {share.downloadLimit
                  ? ` · ${Math.max(0, share.downloadLimit - share.downloads)} downloads remaining`
                  : ` · ${share.downloads} downloads`}
              </span>
              <button
                type="button"
                onClick={() => onNavigateLanding()}
                className="font-label text-label-sm text-light-primary dark:text-dark-primary hover:underline cursor-pointer"
              >
                Send files with PugyoLink
              </button>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
