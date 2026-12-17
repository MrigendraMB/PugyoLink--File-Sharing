import { X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { isSupabaseConfigured, signInWithGoogleOAuth, supabaseConfigError } from '../services/supabaseClient.ts';

interface SignInModalProps {
  isOpen: boolean;
  appMode?: 'preview' | 'production';
  googleOAuthEnabled?: boolean;
  onClose: () => void;
  onPreviewSignIn: (email: string) => Promise<void>;
}

export function SignInModal({
  isOpen,
  appMode = 'preview',
  googleOAuthEnabled = false,
  onClose,
  onPreviewSignIn,
}: SignInModalProps) {
  const [email, setEmail] = useState('alex@studio.io');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const canUseGoogle = googleOAuthEnabled && isSupabaseConfigured;

  const handleGoogleSignIn = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await signInWithGoogleOAuth();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Google Sign-In.');
      setSubmitting(false);
    }
  };

  const handlePreviewSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await onPreviewSignIn(email.trim() || 'alex@studio.io');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="signin-title"
    >
      <div className="w-full max-w-sm rounded-md border border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface p-6 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h2 id="signin-title" className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface">
              Sign in to PugyoLink
            </h2>
            <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
              Manage active transfers, expiration windows, and link access.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="p-1 rounded text-light-muted dark:text-dark-muted hover:text-light-on-surface dark:hover:text-dark-on-surface hover:bg-light-surface-secondary dark:hover:bg-dark-surface-secondary cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <p role="alert" className="font-body text-body-sm text-light-error dark:text-dark-error">
            {error}
          </p>
        )}

        {canUseGoogle ? (
          <div className="flex flex-col gap-3">
            <button
              type="button"
              disabled={submitting}
              onClick={handleGoogleSignIn}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-md hover:opacity-90 disabled:opacity-50 transition-opacity duration-state-change cursor-pointer"
            >
              <span>{submitting ? 'Redirecting to Google…' : 'Continue with Google'}</span>
            </button>
            <p className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text text-center">
              Any uploads created as a guest in this browser will transfer to your account automatically.
            </p>
          </div>
        ) : appMode === 'preview' ? (
          <form onSubmit={handlePreviewSubmit} className="flex flex-col gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">
                Workspace email (preview mode)
              </span>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 py-2 rounded border border-light-border bg-light-surface text-light-on-surface dark:border-dark-border dark:bg-dark-surface-secondary dark:text-dark-on-surface font-body text-body-md focus:outline-none focus-visible:ring-2 focus-visible:ring-light-primary dark:focus-visible:ring-dark-primary focus:border-light-primary dark:focus:border-dark-primary"
              />
            </label>

            <div className="pt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded bg-light-surface text-light-on-surface border border-light-border dark:bg-dark-surface-secondary dark:text-dark-on-surface dark:border-dark-border font-label text-label-md hover:bg-light-surface-secondary dark:hover:bg-dark-surface transition-colors duration-state-change cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 rounded bg-light-primary text-light-on-primary dark:bg-dark-primary dark:text-dark-on-primary font-label text-label-md hover:opacity-90 disabled:opacity-50 transition-opacity duration-state-change cursor-pointer"
              >
                {submitting ? 'Signing in…' : 'Continue to workspace'}
              </button>
            </div>
          </form>
        ) : (
          <p role="alert" className="font-body text-body-sm text-light-error dark:text-dark-error">
            {supabaseConfigError || 'Google Sign-In is unavailable until Supabase Auth configuration is provided.'}
          </p>
        )}
      </div>
    </div>
  );
}

interface LegalModalProps {
  kind: 'privacy' | 'terms' | null;
  onClose: () => void;
}

export function LegalModal({ kind, onClose }: LegalModalProps) {
  if (!kind) return null;

  const isPrivacy = kind === 'privacy';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-title"
    >
      <div className="w-full max-w-md rounded-md border border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface p-6 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <h2 id="legal-title" className="font-headline text-headline-sm text-light-on-surface dark:text-dark-on-surface">
            {isPrivacy ? 'Privacy Policy' : 'Terms of Service'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="p-1 rounded text-light-muted dark:text-dark-muted hover:text-light-on-surface dark:hover:text-dark-on-surface hover:bg-light-surface-secondary dark:hover:bg-dark-surface-secondary cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-col gap-3 font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text">
          {isPrivacy ? (
            <>
              <p>
                PugyoLink stores uploaded files strictly for the duration of your selected expiration window (24 hours, 48 hours, or 7 days).
              </p>
              <p>
                Optional share passwords are salted and hashed before persistence. Files are permanently purged from storage once expired, revoked, or deleted from your dashboard.
              </p>
            </>
          ) : (
            <>
              <p>
                Files shared through PugyoLink are intended for temporary, private delivery up to 2 GB per individual file.
              </p>
              <p>
                Senders are responsible for ensuring shared deliverables comply with applicable copyright and data protection laws. Links may be revoked at any time from the dashboard.
              </p>
            </>
          )}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded bg-light-surface text-light-on-surface border border-light-border dark:bg-dark-surface-secondary dark:text-dark-on-surface dark:border-dark-border font-label text-label-md hover:bg-light-surface-secondary dark:hover:bg-dark-surface transition-colors duration-state-change cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
