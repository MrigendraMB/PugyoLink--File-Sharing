import { Check, CheckCircle2, CloudUpload, Copy, ExternalLink, Eye, EyeOff, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { FileTypeIcon } from '../components/FileTypeIcon.tsx';
import { PublicHeader } from '../components/PublicHeader.tsx';
import { QrCodePreview } from '../components/QrCodePreview.tsx';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { createShareBundle, ensureGuestSession, uploadFileDirect } from '../services/api.ts';
import type { ExpirationOption, ShareRecord, WorkspaceSettings } from '../types.ts';
import { formatBytes, formatExpirationLabel, formatExpiryFull, getFileExtension } from '../utils/format.ts';

export interface StagedUploadFile {
  id: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  extension: string;
  file: File;
}

interface UploadExperiencePageProps {
  isDark: boolean;
  onToggleTheme: () => void;
  isSignedIn: boolean;
  onOpenSignIn: () => void;
  onNavigateDashboard: () => void;
  onNavigateLanding: (anchor?: 'how-it-works' | 'features') => void;
  stagedFiles: StagedUploadFile[];
  onUpdateStagedFiles: (files: StagedUploadFile[]) => void;
  settings: WorkspaceSettings;
  onUploadComplete: (share: ShareRecord) => void;
  onOpenShareLink: (token: string) => void;
}

type UploadStep = 'configure' | 'uploading' | 'success';

function createSampleBundleFiles(): File[] {
  const roadmapText = `PugyoLink Q4 Product Roadmap\nGenerated: ${new Date().toISOString()}\n\nThis sample bundle exercises real presigned upload and server-side verification.`;
  const designBytes = new Uint8Array(64 * 1024);
  designBytes.fill(0x50);
  return [
    new File([roadmapText], 'Q4_Product_Roadmap.txt', { type: 'text/plain' }),
    new File([designBytes], 'Design_System_Assets.bin', { type: 'application/octet-stream' }),
  ];
}

export function UploadExperiencePage({
  isDark,
  onToggleTheme,
  isSignedIn,
  onOpenSignIn,
  onNavigateDashboard,
  onNavigateLanding,
  stagedFiles,
  onUpdateStagedFiles,
  settings,
  onUploadComplete,
  onOpenShareLink,
}: UploadExperiencePageProps) {
  const [step, setStep] = useState<UploadStep>('configure');
  const [expiration, setExpiration] = useState<ExpirationOption>(settings.defaultExpiration);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [downloadLimit, setDownloadLimit] = useState<string>(
    settings.defaultDownloadLimit ? String(settings.defaultDownloadLimit) : ''
  );
  const [uploadProgress, setUploadProgress] = useState(0);
  const [fileProgressMap, setFileProgressMap] = useState<Record<string, number>>({});
  const [uploadSpeedText, setUploadSpeedText] = useState('0 KB/s');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [completedShare, setCompletedShare] = useState<ShareRecord | null>(null);
  const [copied, setCopied] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      if (abortRef.current) abortRef.current.abort();
    };
  }, []);

  const totalSize = stagedFiles.reduce((acc, f) => acc + f.sizeBytes, 0);

  const addRealFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const mapped: StagedUploadFile[] = Array.from(files).map((f) => ({
      id: crypto.randomUUID(),
      name: f.name,
      sizeBytes: f.size,
      mimeType: f.type || 'application/octet-stream',
      extension: getFileExtension(f.name),
      file: f,
    }));
    onUpdateStagedFiles([...stagedFiles, ...mapped]);
    setUploadError(null);
  };

  const loadSampleFiles = () => {
    const sampleRealFiles = createSampleBundleFiles();
    const mapped: StagedUploadFile[] = sampleRealFiles.map((f) => ({
      id: crypto.randomUUID(),
      name: f.name,
      sizeBytes: f.size,
      mimeType: f.type || 'application/octet-stream',
      extension: getFileExtension(f.name),
      file: f,
    }));
    onUpdateStagedFiles(mapped);
    setUploadError(null);
  };

  const removeFile = (id: string) => {
    onUpdateStagedFiles(stagedFiles.filter((f) => f.id !== id));
  };

  const cancelUpload = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setUploadProgress(0);
    setFileProgressMap({});
    setStep('configure');
  };

  const startUpload = async () => {
    if (stagedFiles.length === 0) return;
    setUploadError(null);
    setStep('uploading');
    setUploadProgress(2);
    setFileProgressMap({});

    const controller = new AbortController();
    abortRef.current = controller;
    const startTime = Date.now();

    try {
      if (!isSignedIn) {
        await ensureGuestSession();
      }

      const uploadedIds: string[] = [];
      let completedBytes = 0;

      for (const item of stagedFiles) {
        if (controller.signal.aborted) {
          throw new DOMException('Upload aborted', 'AbortError');
        }

        const uploaded = await uploadFileDirect({
          file: item.file,
          expirationWindow: expiration,
          signal: controller.signal,
          onProgress: (loadedBytes) => {
            const pct = Math.min(100, Math.round((loadedBytes / Math.max(1, item.sizeBytes)) * 100));
            setFileProgressMap((prev) => ({ ...prev, [item.id]: pct }));

            const overallBytes = completedBytes + loadedBytes;
            const overallPct = Math.min(97, Math.round((overallBytes / Math.max(1, totalSize)) * 100));
            setUploadProgress(overallPct);

            const elapsedSec = Math.max(0.2, (Date.now() - startTime) / 1000);
            setUploadSpeedText(`${formatBytes(overallBytes / elapsedSec)}/s`);
          },
        });

        completedBytes += item.sizeBytes;
        setFileProgressMap((prev) => ({ ...prev, [item.id]: 100 }));
        uploadedIds.push(uploaded.id);
      }

      const limitNum =
        downloadLimit.trim() && Number(downloadLimit) > 0
          ? Math.floor(Number(downloadLimit))
          : null;

      const created = await createShareBundle({
        fileIds: uploadedIds,
        expirationWindow: expiration,
        password: password.trim() || undefined,
        maxDownloads: limitNum,
      });

      setUploadProgress(100);
      setCompletedShare(created.share);
      onUploadComplete(created.share);
      setStep('success');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStep('configure');
        return;
      }
      setUploadError(err instanceof Error ? err.message : 'Upload failed. Please try again.');
      setStep('configure');
    } finally {
      abortRef.current = null;
    }
  };

  const shareToken = completedShare?.shareToken || '';
  const shareUrl = shareToken ? `${window.location.origin}/s/${shareToken}` : '';

  const copyShareUrl = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
    } catch {
      // Clipboard fallback
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const resetForAnother = () => {
    onUpdateStagedFiles([]);
    setPassword('');
    setDownloadLimit(settings.defaultDownloadLimit ? String(settings.defaultDownloadLimit) : '');
    setExpiration(settings.defaultExpiration);
    setCompletedShare(null);
    setUploadProgress(0);
    setFileProgressMap({});
    setStep('configure');
  };

  const uploadedBytesEstimate = Math.round((totalSize * uploadProgress) / 100);
  const remainingSec = uploadProgress >= 95 ? 1 : Math.max(1, Math.ceil((100 - uploadProgress) / 25));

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

      <main className="flex-1 max-w-3xl w-full mx-auto px-6 py-8 flex flex-col gap-6">
        {/* Workflow State Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-light-border dark:border-dark-border">
          <div className="flex flex-col gap-1">
            <h1 className="font-headline text-headline-md text-light-on-background dark:text-dark-on-background">
              Upload &amp; share files
            </h1>
            <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text tabular-nums">
              {stagedFiles.length} {stagedFiles.length === 1 ? 'file' : 'files'} selected · {formatBytes(totalSize)} total · 2 GB max per file
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Upload workflow states"
            className="inline-flex p-1 rounded border border-light-border dark:border-dark-border bg-light-surface-secondary dark:bg-dark-surface-secondary gap-1"
          >
            {(
              [
                { id: 'configure', label: '1. Configure', enabled: step !== 'uploading' },
                { id: 'uploading', label: '2. Uploading', enabled: step === 'uploading' },
                { id: 'success', label: '3. Link ready', enabled: Boolean(completedShare) },
              ] as const
            ).map((tab) => {
              const active = step === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  disabled={!tab.enabled}
                  onClick={() => {
                    if (tab.enabled) setStep(tab.id);
                  }}
                  className={`px-3 py-1 rounded-sm font-label text-label-sm whitespace-nowrap shrink-0 transition-colors duration-state-change ${
                    active
                      ? 'bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface border border-light-border dark:border-dark-border'
                      : tab.enabled
                        ? 'text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface cursor-pointer'
                        : 'text-light-muted dark:text-dark-muted opacity-60 cursor-not-allowed'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            addRealFiles(e.target.files);
            e.target.value = '';
          }}
        />

        {/* STEP 1: CONFIGURE */}
        {step === 'configure' && (
          <section className="flex flex-col gap-6">
            {uploadError && (
              <div
                role="alert"
                className="px-4 py-3 rounded border border-light-error dark:border-dark-error bg-light-surface dark:bg-dark-surface text-light-error dark:text-dark-error font-body text-body-sm"
              >
                {uploadError}
              </div>
            )}

            {/* Compact File List */}
            <div className="border border-light-border dark:border-dark-border rounded-md bg-light-surface dark:bg-dark-surface overflow-hidden">
              <div className="px-4 py-3 border-b border-light-border dark:border-dark-border bg-light-surface-secondary dark:bg-dark-surface-secondary flex items-center justify-between gap-3">
                <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface tabular-nums">
                  Selected files ({stagedFiles.length})
                </span>
                <div className="flex items-center gap-4">
                  {stagedFiles.length === 0 && (
                    <button
                      type="button"
                      onClick={loadSampleFiles}
                      className="font-label text-label-sm text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface underline underline-offset-4 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Load sample files
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1 font-label text-label-sm text-light-on-surface dark:text-dark-on-surface hover:text-light-primary dark:hover:text-dark-primary underline underline-offset-4 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Add more files</span>
                  </button>
                </div>
              </div>

              {stagedFiles.length === 0 ? (
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    addRealFiles(e.dataTransfer.files);
                  }}
                  className="p-8 flex flex-col items-center justify-center text-center gap-2 cursor-pointer hover:bg-light-surface-secondary dark:hover:bg-dark-surface-secondary transition-colors duration-state-change"
                >
                  <CloudUpload className="w-5 h-5 text-light-secondary-text dark:text-dark-secondary-text" aria-hidden="true" />
                  <p className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">
                    Drop files here or <span className="text-light-primary dark:text-dark-primary underline underline-offset-4">browse</span>
                  </p>
                  <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
                    No files staged yet. Add files from your device to configure your share link.
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-light-border dark:divide-dark-border">
                  {stagedFiles.map((file) => (
                    <li key={file.id} className="px-4 py-3 flex items-center justify-between gap-3">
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
                        onClick={() => removeFile(file.id)}
                        aria-label={`Remove ${file.name}`}
                        className="p-1 rounded text-light-muted dark:text-dark-muted hover:text-light-on-surface dark:hover:text-dark-on-surface hover:bg-light-surface-secondary dark:hover:bg-dark-surface-secondary cursor-pointer shrink-0"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Sharing Configuration Form */}
            <div className="border border-light-border dark:border-dark-border rounded-md bg-light-surface dark:bg-dark-surface p-6 flex flex-col gap-4">
              <h2 className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface">
                Sharing settings
              </h2>

              <div className="flex flex-col gap-4">
                {/* Expiration */}
                <div className="flex flex-col gap-1">
                  <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">
                    Expiration
                  </span>
                  <div
                    className="grid grid-cols-3 border border-light-border dark:border-dark-border rounded overflow-hidden bg-light-surface-secondary dark:bg-dark-surface-secondary max-w-md"
                    role="radiogroup"
                    aria-label="Link expiration"
                  >
                    {(
                      [
                        { value: '24h', label: '24 hours' },
                        { value: '48h', label: '48 hours' },
                        { value: '7d', label: '7 days' },
                      ] as const
                    ).map((opt, idx) => {
                      const active = expiration === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => setExpiration(opt.value)}
                          className={`py-2 px-3 font-label text-label-sm whitespace-nowrap cursor-pointer transition-colors duration-state-change ${
                            idx < 2 ? 'border-r border-light-border dark:border-dark-border' : ''
                          } ${
                            active
                              ? 'bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface'
                              : 'text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Optional Password */}
                  <label className="flex flex-col gap-1">
                    <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">
                      Password (optional)
                    </span>
                    <div className="relative flex items-center">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="No password"
                        className="w-full pl-3 pr-9 py-2 rounded border border-light-border bg-light-surface text-light-on-surface placeholder:text-light-muted dark:border-dark-border dark:bg-dark-surface-secondary dark:text-dark-on-surface dark:placeholder:text-dark-muted font-body text-body-md focus:outline-none focus-visible:ring-2 focus-visible:ring-light-primary dark:focus-visible:ring-dark-primary focus:border-light-primary dark:focus:border-dark-primary"
                      />
                      {password.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2 p-1 text-light-muted dark:text-dark-muted hover:text-light-on-surface dark:hover:text-dark-on-surface cursor-pointer"
                        >
                          {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      )}
                    </div>
                  </label>

                  {/* Optional Download Limit */}
                  <label className="flex flex-col gap-1">
                    <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">
                      Download limit (optional)
                    </span>
                    <input
                      type="number"
                      min={1}
                      value={downloadLimit}
                      onChange={(e) => setDownloadLimit(e.target.value)}
                      placeholder="Unlimited"
                      className="w-full px-3 py-2 rounded border border-light-border bg-light-surface text-light-on-surface placeholder:text-light-muted dark:border-dark-border dark:bg-dark-surface-secondary dark:text-dark-on-surface dark:placeholder:text-dark-muted font-body text-body-md tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-light-primary dark:focus-visible:ring-dark-primary focus:border-light-primary dark:focus:border-dark-primary"
                    />
                  </label>
                </div>
              </div>

              <div className="pt-3 border-t border-light-border dark:border-dark-border flex flex-wrap items-center justify-between gap-3">
                <span className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
                  Files are encrypted in transit and deleted automatically upon expiration.
                </span>
                <button
                  type="button"
                  disabled={stagedFiles.length === 0}
                  onClick={startUpload}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-md hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity duration-state-change shrink-0 whitespace-nowrap cursor-pointer"
                >
                  Upload and generate link
                </button>
              </div>
            </div>
          </section>
        )}

        {/* STEP 2: UPLOADING */}
        {step === 'uploading' && (
          <section className="flex flex-col gap-4">
            <div className="border border-light-border dark:border-dark-border rounded-md bg-light-surface dark:bg-dark-surface p-6 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col gap-1">
                  <h2 className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface">
                    Uploading {stagedFiles.length} {stagedFiles.length === 1 ? 'file' : 'files'}…
                  </h2>
                  <p className="font-mono text-mono-sm text-light-secondary-text dark:text-dark-secondary-text tabular-nums">
                    {formatBytes(uploadedBytesEstimate)} of {formatBytes(totalSize)} · {uploadSpeedText} · {remainingSec}s remaining
                  </p>
                </div>
                <button
                  type="button"
                  onClick={cancelUpload}
                  className="inline-flex items-center justify-center px-4 py-2 rounded bg-light-surface text-light-on-surface border border-light-border dark:bg-dark-surface-secondary dark:text-dark-on-surface dark:border-dark-border font-label text-label-md hover:bg-light-surface-secondary dark:hover:bg-dark-surface transition-colors duration-state-change cursor-pointer shrink-0"
                >
                  Cancel
                </button>
              </div>

              {/* Overall Progress Bar */}
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <span className="font-label text-label-sm text-light-secondary-text dark:text-dark-secondary-text">
                    Overall progress
                  </span>
                  <span className="font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface tabular-nums">
                    {uploadProgress}%
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-light-surface-secondary dark:bg-dark-surface-secondary overflow-hidden">
                  <div
                    className="h-full bg-light-primary dark:bg-dark-primary rounded-full transition-all duration-state-change"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>
              </div>

              {/* Individual File Progress */}
              <ul className="divide-y divide-light-border dark:divide-dark-border border-t border-light-border dark:border-dark-border">
                {stagedFiles.map((file) => {
                  const filePct = fileProgressMap[file.id] ?? 0;
                  const isDone = filePct >= 100 || uploadProgress >= 100;
                  const transferred = isDone ? file.sizeBytes : Math.round((file.sizeBytes * filePct) / 100);

                  return (
                    <li key={file.id} className="py-3 flex flex-col gap-1">
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface truncate">
                          {file.name}
                        </span>
                        <span
                          className={`font-mono text-mono-sm tabular-nums shrink-0 ${
                            isDone
                              ? 'text-light-success dark:text-dark-success'
                              : 'text-light-secondary-text dark:text-dark-secondary-text'
                          }`}
                        >
                          {isDone
                            ? `${formatBytes(file.sizeBytes)} · Completed`
                            : `${formatBytes(transferred)} / ${formatBytes(file.sizeBytes)} · ${filePct}%`}
                        </span>
                      </div>
                      <div className="w-full h-1 rounded-full bg-light-surface-secondary dark:bg-dark-surface-secondary overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-state-change ${
                            isDone ? 'bg-light-success dark:bg-dark-success' : 'bg-light-primary dark:bg-dark-primary'
                          }`}
                          style={{ width: `${isDone ? 100 : filePct}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </section>
        )}

        {/* STEP 3: SUCCESS STATE */}
        {step === 'success' && completedShare && (
          <section className="flex flex-col gap-4">
            <div className="border border-light-border dark:border-dark-border rounded-md bg-light-surface dark:bg-dark-surface p-6 flex flex-col gap-6">
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-light-border dark:border-dark-border">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="w-5 h-5 text-light-success dark:text-dark-success mt-1 shrink-0" aria-hidden="true" />
                  <div className="flex flex-col gap-1">
                    <h2 className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface">
                      Upload completed
                    </h2>
                    <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text tabular-nums">
                      {completedShare.files.length} {completedShare.files.length === 1 ? 'file' : 'files'} ({formatBytes(completedShare.totalSizeBytes)}) · Expires {formatExpiryFull(completedShare.expiresAt)}
                    </p>
                  </div>
                </div>
                <StatusBadge status="Link active" />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-start">
                {/* Share URL & Details */}
                <div className="md:col-span-2 flex flex-col gap-4">
                  <div className="flex flex-col gap-1">
                    <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">
                      Sharing URL
                    </span>
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        value={shareUrl}
                        aria-label="Sharing URL"
                        className="flex-1 min-w-0 px-3 py-2 rounded border border-light-border bg-light-surface-secondary text-light-on-surface dark:border-dark-border dark:bg-dark-surface-secondary dark:text-dark-on-surface font-mono text-mono-md focus:outline-none focus-visible:ring-2 focus-visible:ring-light-primary dark:focus-visible:ring-dark-primary"
                      />
                      <button
                        type="button"
                        onClick={copyShareUrl}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-md hover:opacity-90 transition-opacity duration-state-change shrink-0 whitespace-nowrap cursor-pointer"
                      >
                        {copied ? <Check className="w-4 h-4" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}
                        <span>{copied ? 'Copied' : 'Copy link'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => shareToken && onOpenShareLink(shareToken)}
                        aria-label="Open share link"
                        className="inline-flex items-center justify-center p-2 rounded border border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface-secondary text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-secondary dark:hover:bg-dark-surface transition-colors duration-state-change shrink-0 cursor-pointer"
                      >
                        <ExternalLink className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1 pt-2 border-t border-light-border dark:border-dark-border">
                    <span className="font-label text-label-sm text-light-secondary-text dark:text-dark-secondary-text">
                      Included files
                    </span>
                    <ul className="flex flex-col gap-1">
                      {completedShare.files.map((file) => (
                        <li key={file.id} className="flex items-center justify-between gap-3 text-body-sm">
                          <span className="font-body text-body-sm text-light-on-surface dark:text-dark-on-surface truncate">
                            {file.name}
                          </span>
                          <span className="font-mono text-mono-sm text-light-secondary-text dark:text-dark-secondary-text tabular-nums shrink-0">
                            {formatBytes(file.sizeBytes)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                {/* QR Code */}
                <QrCodePreview url={shareUrl} />
              </div>

              <div className="pt-4 border-t border-light-border dark:border-dark-border flex flex-wrap items-center justify-between gap-3">
                <span className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text tabular-nums">
                  Expiration: {formatExpirationLabel(completedShare.expirationWindow)} · Password:{' '}
                  {completedShare.hasPassword ? 'Enabled' : 'None'}
                  {completedShare.downloadLimit ? ` · Limit: ${completedShare.downloadLimit}` : ''}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onNavigateDashboard}
                    className="inline-flex items-center justify-center px-4 py-2 rounded bg-light-surface text-light-on-surface border border-light-border dark:bg-dark-surface-secondary dark:text-dark-on-surface dark:border-dark-border font-label text-label-md hover:bg-light-surface-secondary dark:hover:bg-dark-surface transition-colors duration-state-change cursor-pointer whitespace-nowrap"
                  >
                    View in dashboard
                  </button>
                  <button
                    type="button"
                    onClick={resetForAnother}
                    className="inline-flex items-center justify-center px-4 py-2 rounded bg-light-surface text-light-on-surface border border-light-border dark:bg-dark-surface-secondary dark:text-dark-on-surface dark:border-dark-border font-label text-label-md hover:bg-light-surface-secondary dark:hover:bg-dark-surface transition-colors duration-state-change cursor-pointer whitespace-nowrap"
                  >
                    Share another file
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
