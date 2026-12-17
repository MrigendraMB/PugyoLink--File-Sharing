export type ExpirationOption = '24h' | '48h' | '7d';

export type ShareStatus = 'Active' | 'Protected' | 'Expiring' | 'Expired' | 'Revoked';

export interface ShareFileItem {
  id: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  extension: string;
}

export interface ShareRecord {
  id: string;
  code: string;
  files: ShareFileItem[];
  totalSizeBytes: number;
  createdAt: string;
  expiresAt: string;
  expirationWindow: ExpirationOption;
  downloads: number;
  downloadLimit: number | null;
  hasPassword: boolean;
  revoked: boolean;
  status: ShareStatus;
  isSeeded?: boolean;
}

export interface WorkspaceSettings {
  displayName: string;
  email: string;
  defaultExpiration: ExpirationOption;
  defaultDownloadLimit: number | null;
  requirePasswordByDefault: boolean;
}

export type AppRoute =
  | { page: 'landing' }
  | { page: 'upload' }
  | { page: 'dashboard'; tab: 'overview' | 'my-files' | 'shared-files' | 'settings' }
  | { page: 'download'; code: string };
