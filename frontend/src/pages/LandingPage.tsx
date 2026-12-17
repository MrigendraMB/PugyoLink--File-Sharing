import { Clock, CloudUpload, Link2, Lock, Trash2 } from 'lucide-react';
import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { PublicHeader } from '../components/PublicHeader.tsx';

interface LandingPageProps {
  isDark: boolean;
  onToggleTheme: () => void;
  isSignedIn: boolean;
  onOpenSignIn: () => void;
  onNavigateDashboard: () => void;
  onFilesSelected: (files: File[]) => void;
  onNavigateUpload: () => void;
  onOpenLegal: (kind: 'privacy' | 'terms') => void;
  onNavigateLanding: (anchor?: 'how-it-works' | 'features') => void;
}

export function LandingPage({
  isDark,
  onToggleTheme,
  isSignedIn,
  onOpenSignIn,
  onNavigateDashboard,
  onFilesSelected,
  onNavigateUpload,
  onOpenLegal,
  onNavigateLanding,
}: LandingPageProps) {
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    onFilesSelected(Array.from(fileList));
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    handleFiles(e.dataTransfer.files);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInputRef.current?.click();
    }
  };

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

      <main className="flex-1 max-w-5xl w-full mx-auto px-6 py-12 flex flex-col gap-12">
        {/* Hero & Upload Area */}
        <section className="max-w-2xl mx-auto w-full flex flex-col gap-6">
          <div className="flex flex-col gap-2">
            <h1 className="font-headline text-headline-lg text-light-on-background dark:text-dark-on-background text-balance">
              Send it. It&apos;s there.
            </h1>
            <p className="font-body text-body-lg text-light-secondary-text dark:text-dark-secondary-text text-pretty max-w-prose">
              Send large files securely. No complicated setup. Just upload, share, and you&apos;re done.
            </p>
          </div>

          {/* Practical Drag-and-Drop Upload Component */}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              handleFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <div
            role="button"
            tabIndex={0}
            aria-label="Drop files here or browse to upload"
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={handleKeyDown}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`group rounded-md border border-dashed p-8 flex flex-col items-center justify-center text-center gap-3 cursor-pointer transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-light-primary dark:focus-visible:ring-dark-primary ${
              isDragging
                ? 'border-light-primary dark:border-dark-primary bg-light-surface-secondary dark:bg-dark-surface-secondary'
                : 'border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface hover:border-light-primary dark:hover:border-dark-primary hover:bg-light-surface-secondary dark:hover:bg-dark-surface-secondary'
            }`}
          >
            <div className="w-10 h-10 rounded border border-light-border dark:border-dark-border bg-light-surface-secondary dark:bg-dark-surface-secondary flex items-center justify-center text-light-on-surface dark:text-dark-on-surface group-hover:text-light-primary dark:group-hover:text-dark-primary transition-colors duration-state-change">
              <CloudUpload className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="flex flex-col gap-1">
              <p className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">
                <span>Drop files here or </span>
                <span className="text-light-primary dark:text-dark-primary underline underline-offset-4">browse</span>
              </p>
              <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text tabular-nums">
                Maximum individual file size: 2 GB · Multiple file support · No account required
              </p>
            </div>
          </div>

          {/* Quick Configuration Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded border border-light-border dark:border-dark-border bg-light-surface-secondary dark:bg-dark-surface-secondary">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-light-secondary-text dark:text-dark-secondary-text shrink-0" aria-hidden="true" />
              <span className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
                Links expire automatically after 24 hours, 48 hours, or 7 days.
              </span>
            </div>
            <button
              type="button"
              onClick={onNavigateUpload}
              className="font-mono text-mono-sm text-light-on-surface-secondary dark:text-dark-muted hover:text-light-primary dark:hover:text-dark-primary tabular-nums transition-colors duration-state-change cursor-pointer whitespace-nowrap shrink-0"
            >
              TLS 1.3 · Private
            </button>
          </div>
        </section>

        {/* Concise Supporting Information */}
        <section id="features" className="max-w-2xl mx-auto w-full pt-6 border-t border-light-border dark:border-dark-border">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-2 text-light-on-surface dark:text-dark-on-surface">
                <Link2 className="w-4 h-4 text-light-secondary-text dark:text-dark-secondary-text shrink-0" aria-hidden="true" />
                <h2 className="font-label text-label-lg">Easy file sharing</h2>
              </div>
              <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text text-pretty">
                Upload one or multiple files up to 2 GB each and get a clean download link immediately.
              </p>
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-2 text-light-on-surface dark:text-dark-on-surface">
                <Lock className="w-4 h-4 text-light-secondary-text dark:text-dark-secondary-text shrink-0" aria-hidden="true" />
                <h2 className="font-label text-label-lg">Optional password protection</h2>
              </div>
              <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text text-pretty">
                Add a password or cap total downloads before sharing sensitive deliverables.
              </p>
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-2 text-light-on-surface dark:text-dark-on-surface">
                <Trash2 className="w-4 h-4 text-light-secondary-text dark:text-dark-secondary-text shrink-0" aria-hidden="true" />
                <h2 className="font-label text-label-lg">Automatic expiration</h2>
              </div>
              <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text text-pretty">
                Files are privately stored and permanently removed once their expiration window passes.
              </p>
            </div>
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="max-w-2xl mx-auto w-full pt-6 border-t border-light-border dark:border-dark-border flex flex-col gap-4">
          <h2 className="font-headline text-headline-sm text-light-on-background dark:text-dark-on-background">
            How it works
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="flex flex-col gap-1">
              <span className="font-mono text-mono-sm text-light-primary dark:text-dark-primary tabular-nums">01</span>
              <h3 className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">Drop your files</h3>
              <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
                Select one or more deliverables up to 2 GB per file directly from your device.
              </p>
            </div>
            <div className="flex flex-col gap-1">
              <span className="font-mono text-mono-sm text-light-primary dark:text-dark-primary tabular-nums">02</span>
              <h3 className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">Set access rules</h3>
              <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
                Choose a 24h, 48h, or 7-day expiration window, password, and download limit.
              </p>
            </div>
            <div className="flex flex-col gap-1">
              <span className="font-mono text-mono-sm text-light-primary dark:text-dark-primary tabular-nums">03</span>
              <h3 className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">Share the link</h3>
              <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
                Copy the short link or scan the QR code to deliver files on desktop or mobile.
              </p>
            </div>
          </div>
        </section>
      </main>

      {/* Minimal Footer */}
      <footer className="border-t border-light-border dark:border-dark-border bg-light-background dark:bg-dark-background">
        <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between gap-4">
          <span className="font-body text-body-sm text-light-on-surface-secondary dark:text-dark-muted">
            PugyoLink · Temporary, private file sharing
          </span>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => onOpenLegal('privacy')}
              className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface cursor-pointer"
            >
              Privacy
            </button>
            <button
              type="button"
              onClick={() => onOpenLegal('terms')}
              className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface cursor-pointer"
            >
              Terms
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
