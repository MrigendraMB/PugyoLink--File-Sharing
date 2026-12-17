import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express from 'express';
import multer from 'multer';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';
import type { ExpirationOption, ShareFileItem, ShareRecord, ShareStatus, WorkspaceSettings } from './src/types.ts';

dotenv.config();

const PORT = 3000;
const DATA_DIR = path.resolve(process.cwd(), '.pugyolink_data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const SHARES_FILE = path.join(DATA_DIR, 'shares.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const TOKEN_SECRET = process.env.PUGYOLINK_SECRET || crypto.randomBytes(32).toString('hex');

interface StoredShareFile extends ShareFileItem {
  storageName?: string;
}

interface StoredShare {
  id: string;
  code: string;
  files: StoredShareFile[];
  totalSizeBytes: number;
  createdAt: string;
  expiresAt: string;
  expirationWindow: ExpirationOption;
  downloads: number;
  downloadLimit: number | null;
  passwordHash?: string;
  revoked: boolean;
  isSeeded?: boolean;
}

function ensureDataDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, key] = storedHash.split(':');
  if (!salt || !key) return false;
  const keyBuffer = Buffer.from(key, 'hex');
  const derived = crypto.scryptSync(password, salt, 64);
  if (keyBuffer.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuffer, derived);
}

function signAccessToken(code: string): string {
  const exp = Date.now() + 1000 * 60 * 30; // 30 mins
  const payload = `${code}.${exp}`;
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifyAccessToken(code: string, token: string | undefined): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [tokenCode, expStr, sig] = parts;
  if (tokenCode !== code) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Date.now() > exp) return false;
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(`${tokenCode}.${expStr}`).digest('hex');
  const sigBuf = Buffer.from(sig, 'hex');
  const expBuf = Buffer.from(expected, 'hex');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

function computeStatus(share: StoredShare): ShareStatus {
  if (share.revoked) return 'Revoked';
  const now = Date.now();
  const expiresMs = new Date(share.expiresAt).getTime();
  if (now >= expiresMs) return 'Expired';
  if (share.downloadLimit !== null && share.downloads >= share.downloadLimit) return 'Expired';
  const remainingMs = expiresMs - now;
  if (remainingMs <= 6 * 60 * 60 * 1000) return 'Expiring';
  if (share.passwordHash) return 'Protected';
  return 'Active';
}

function toPublicShare(share: StoredShare): ShareRecord {
  return {
    id: share.id,
    code: share.code,
    files: share.files.map(({ storageName: _ignored, ...rest }) => rest),
    totalSizeBytes: share.totalSizeBytes,
    createdAt: share.createdAt,
    expiresAt: share.expiresAt,
    expirationWindow: share.expirationWindow,
    downloads: share.downloads,
    downloadLimit: share.downloadLimit,
    hasPassword: Boolean(share.passwordHash),
    revoked: share.revoked,
    status: computeStatus(share),
    isSeeded: share.isSeeded,
  };
}

function createInitialSeedShares(): StoredShare[] {
  const now = Date.now();
  const hour = 60 * 60 * 1000;
  const day = 24 * hour;

  return [
    {
      id: 'seed-1',
      code: '9x4m-k2p8',
      files: [
        {
          id: 'file-seed-1',
          name: 'Q4_Product_Roadmap.pdf',
          sizeBytes: Math.round(14.2 * 1024 * 1024),
          mimeType: 'application/pdf',
          extension: 'PDF',
        },
      ],
      totalSizeBytes: Math.round(14.2 * 1024 * 1024),
      createdAt: new Date(now - 6 * hour).toISOString(),
      expiresAt: new Date(now + 18 * hour).toISOString(),
      expirationWindow: '24h',
      downloads: 12,
      downloadLimit: null,
      revoked: false,
      isSeeded: true,
    },
    {
      id: 'seed-2',
      code: '7b2n-q9w1',
      files: [
        {
          id: 'file-seed-2',
          name: 'Design_System_Assets.zip',
          sizeBytes: Math.round(142.8 * 1024 * 1024),
          mimeType: 'application/zip',
          extension: 'ZIP',
        },
      ],
      totalSizeBytes: Math.round(142.8 * 1024 * 1024),
      createdAt: new Date(now - day).toISOString(),
      expiresAt: new Date(now + 6 * day).toISOString(),
      expirationWindow: '7d',
      downloads: 48,
      downloadLimit: 100,
      passwordHash: hashPassword('pugyo'),
      revoked: false,
      isSeeded: true,
    },
    {
      id: 'seed-3',
      code: '4c8v-m3r5',
      files: [
        {
          id: 'file-seed-3',
          name: 'Onboarding_Walkthrough.mp4',
          sizeBytes: Math.round(1.24 * 1024 * 1024 * 1024),
          mimeType: 'video/mp4',
          extension: 'MP4',
        },
      ],
      totalSizeBytes: Math.round(1.24 * 1024 * 1024 * 1024),
      createdAt: new Date(now - 21 * hour).toISOString(),
      expiresAt: new Date(now + 3 * hour).toISOString(),
      expirationWindow: '24h',
      downloads: 9,
      downloadLimit: null,
      revoked: false,
      isSeeded: true,
    },
    {
      id: 'seed-4',
      code: '2k9p-x6t4',
      files: [
        {
          id: 'file-seed-4',
          name: 'Client_Contract_v3.docx',
          sizeBytes: 842 * 1024,
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          extension: 'DOCX',
        },
      ],
      totalSizeBytes: 842 * 1024,
      createdAt: new Date(now - 2 * day).toISOString(),
      expiresAt: new Date(now + 5 * day).toISOString(),
      expirationWindow: '7d',
      downloads: 4,
      downloadLimit: 10,
      revoked: false,
      isSeeded: true,
    },
    {
      id: 'seed-5',
      code: '8h1z-n5d2',
      files: [
        {
          id: 'file-seed-5',
          name: 'Hero_Photography_RAW.jpg',
          sizeBytes: Math.round(28.4 * 1024 * 1024),
          mimeType: 'image/jpeg',
          extension: 'JPG',
        },
      ],
      totalSizeBytes: Math.round(28.4 * 1024 * 1024),
      createdAt: new Date(now - 5 * day).toISOString(),
      expiresAt: new Date(now - 2 * hour).toISOString(),
      expirationWindow: '48h',
      downloads: 31,
      downloadLimit: null,
      revoked: false,
      isSeeded: true,
    },
  ];
}

function readShares(): StoredShare[] {
  ensureDataDirs();
  if (!fs.existsSync(SHARES_FILE)) {
    const initial = createInitialSeedShares();
    fs.writeFileSync(SHARES_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }
  try {
    const raw = fs.readFileSync(SHARES_FILE, 'utf-8');
    return JSON.parse(raw) as StoredShare[];
  } catch {
    return [];
  }
}

function writeShares(shares: StoredShare[]) {
  ensureDataDirs();
  fs.writeFileSync(SHARES_FILE, JSON.stringify(shares, null, 2));
}

function readSettings(): WorkspaceSettings {
  ensureDataDirs();
  const defaults: WorkspaceSettings = {
    displayName: 'Alex Mercer',
    email: 'alex@studio.io',
    defaultExpiration: '24h',
    defaultDownloadLimit: null,
    requirePasswordByDefault: false,
  };
  if (!fs.existsSync(SETTINGS_FILE)) {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(defaults, null, 2));
    return defaults;
  }
  try {
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf-8');
    return { ...defaults, ...(JSON.parse(raw) as Partial<WorkspaceSettings>) };
  } catch {
    return defaults;
  }
}

function writeSettings(settings: WorkspaceSettings) {
  ensureDataDirs();
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
}

function generateShareCode(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const part = () =>
    Array.from({ length: 4 }, () => chars[crypto.randomInt(0, chars.length)]).join('');
  return `${part()}-${part()}`;
}

function expirationMs(window: ExpirationOption): number {
  switch (window) {
    case '48h':
      return 48 * 60 * 60 * 1000;
    case '7d':
      return 7 * 24 * 60 * 60 * 1000;
    case '24h':
    default:
      return 24 * 60 * 60 * 1000;
  }
}

function getExtension(filename: string): string {
  const ext = path.extname(filename).replace('.', '').toUpperCase();
  return ext || 'FILE';
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    ensureDataDirs();
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const safeExt = path.extname(file.originalname).replace(/[^a-zA-Z0-9.]/g, '');
    cb(null, `${crypto.randomUUID()}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 2 * 1024 * 1024 * 1024, // 2 GB max per file
    files: 25,
  },
});

async function startServer() {
  ensureDataDirs();
  const app = express();
  app.use(express.json());

  // List all shares for dashboard
  app.get('/api/shares', (_req, res) => {
    const shares = readShares()
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map(toPublicShare);
    res.json({ shares });
  });

  // Upload files & create share link
  app.post('/api/shares', upload.array('files', 25), (req, res) => {
    try {
      const uploadedFiles = (req.files as Express.Multer.File[]) || [];
      const sampleFilesRaw = req.body?.sampleFiles;
      const expRaw = (req.body?.expiration as ExpirationOption) || '24h';
      const expirationWindow: ExpirationOption = ['24h', '48h', '7d'].includes(expRaw) ? expRaw : '24h';
      const passwordRaw = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
      const limitRaw = req.body?.downloadLimit ? Number(req.body.downloadLimit) : null;
      const downloadLimit = limitRaw && Number.isInteger(limitRaw) && limitRaw > 0 ? limitRaw : null;

      let storedFiles: StoredShareFile[] = [];

      if (uploadedFiles.length > 0) {
        storedFiles = uploadedFiles.map((f) => ({
          id: crypto.randomUUID(),
          name: f.originalname,
          sizeBytes: f.size,
          mimeType: f.mimetype || 'application/octet-stream',
          extension: getExtension(f.originalname),
          storageName: f.filename,
        }));
      } else if (typeof sampleFilesRaw === 'string' && sampleFilesRaw.trim().length > 0) {
        const parsed = JSON.parse(sampleFilesRaw) as Array<{ name: string; sizeBytes: number; mimeType?: string }>;
        storedFiles = parsed.map((f) => ({
          id: crypto.randomUUID(),
          name: String(f.name || 'Untitled_File.bin'),
          sizeBytes: Number(f.sizeBytes || 1024),
          mimeType: f.mimeType || 'application/octet-stream',
          extension: getExtension(String(f.name || 'FILE')),
        }));
      }

      if (storedFiles.length === 0) {
        res.status(400).json({ error: 'At least one file is required to create a share link.' });
        return;
      }

      const shares = readShares();
      let code = generateShareCode();
      while (shares.some((s) => s.code === code)) {
        code = generateShareCode();
      }

      const now = Date.now();
      const newShare: StoredShare = {
        id: crypto.randomUUID(),
        code,
        files: storedFiles,
        totalSizeBytes: storedFiles.reduce((acc, f) => acc + f.sizeBytes, 0),
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + expirationMs(expirationWindow)).toISOString(),
        expirationWindow,
        downloads: 0,
        downloadLimit,
        passwordHash: passwordRaw ? hashPassword(passwordRaw) : undefined,
        revoked: false,
        isSeeded: uploadedFiles.length === 0,
      };

      shares.unshift(newShare);
      writeShares(shares);

      res.status(201).json({ share: toPublicShare(newShare) });
    } catch (err) {
      console.error('Upload error:', err);
      res.status(500).json({ error: 'Failed to process file upload.' });
    }
  });

  // Get public share details
  app.get('/api/shares/:code', (req, res) => {
    const shares = readShares();
    const share = shares.find((s) => s.code === req.params.code);
    if (!share) {
      res.status(404).json({ error: 'This link does not exist or has been removed.' });
      return;
    }
    res.json({ share: toPublicShare(share) });
  });

  // Verify password for protected share
  app.post('/api/shares/:code/verify', (req, res) => {
    const shares = readShares();
    const share = shares.find((s) => s.code === req.params.code);
    if (!share) {
      res.status(404).json({ error: 'Link not found.' });
      return;
    }
    const status = computeStatus(share);
    if (status === 'Expired' || status === 'Revoked') {
      res.status(410).json({ error: `This link is ${status.toLowerCase()}.` });
      return;
    }
    if (!share.passwordHash) {
      res.json({ verified: true, token: signAccessToken(share.code) });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!verifyPassword(password, share.passwordHash)) {
      res.status(401).json({ error: 'Incorrect password. Please try again.' });
      return;
    }
    res.json({ verified: true, token: signAccessToken(share.code) });
  });

  // Download a file from a share
  app.get('/api/shares/:code/download/:fileId', (req, res) => {
    const shares = readShares();
    const idx = shares.findIndex((s) => s.code === req.params.code);
    if (idx === -1) {
      res.status(404).json({ error: 'Share not found.' });
      return;
    }
    const share = shares[idx];
    const status = computeStatus(share);
    if (status === 'Expired' || status === 'Revoked') {
      res.status(410).json({ error: `This share is ${status.toLowerCase()}.` });
      return;
    }

    if (share.passwordHash) {
      const token = (req.query.token as string | undefined) || req.header('x-share-token');
      if (!verifyAccessToken(share.code, token)) {
        res.status(401).json({ error: 'Password verification required.' });
        return;
      }
    }

    const file = share.files.find((f) => f.id === req.params.fileId);
    if (!file) {
      res.status(404).json({ error: 'File not found in this share.' });
      return;
    }

    share.downloads += 1;
    shares[idx] = share;
    writeShares(shares);

    if (file.storageName) {
      const filePath = path.join(UPLOADS_DIR, file.storageName);
      if (fs.existsSync(filePath)) {
        res.download(filePath, file.name);
        return;
      }
    }

    // Fallback for seeded demo items so download action always succeeds cleanly
    const sampleContent = [
      `PugyoLink — Shared File Preview`,
      `File: ${file.name}`,
      `Original Size: ${file.sizeBytes} bytes`,
      `Share Code: ${share.code}`,
      `Generated: ${new Date().toISOString()}`,
      ``,
      `This file is a demonstration artifact from the PugyoLink workspace.`,
    ].join('\n');

    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(file.name)}"`);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.send(Buffer.from(sampleContent, 'utf-8'));
  });

  // Update share (edit expiration or revoke/restore)
  app.patch('/api/shares/:code', (req, res) => {
    const shares = readShares();
    const idx = shares.findIndex((s) => s.code === req.params.code);
    if (idx === -1) {
      res.status(404).json({ error: 'Share not found.' });
      return;
    }
    const share = shares[idx];
    const { expiration, revoked } = req.body as { expiration?: ExpirationOption; revoked?: boolean };

    if (expiration && ['24h', '48h', '7d'].includes(expiration)) {
      share.expirationWindow = expiration;
      share.expiresAt = new Date(Date.now() + expirationMs(expiration)).toISOString();
      share.revoked = false;
    }
    if (typeof revoked === 'boolean') {
      share.revoked = revoked;
    }

    shares[idx] = share;
    writeShares(shares);
    res.json({ share: toPublicShare(share) });
  });

  // Delete share and underlying files
  app.delete('/api/shares/:code', (req, res) => {
    const shares = readShares();
    const idx = shares.findIndex((s) => s.code === req.params.code);
    if (idx === -1) {
      res.status(404).json({ error: 'Share not found.' });
      return;
    }
    const [removed] = shares.splice(idx, 1);
    for (const file of removed.files) {
      if (file.storageName) {
        const fp = path.join(UPLOADS_DIR, file.storageName);
        if (fs.existsSync(fp)) {
          fs.unlinkSync(fp);
        }
      }
    }
    writeShares(shares);
    res.json({ deleted: true });
  });

  // Workspace Settings
  app.get('/api/settings', (_req, res) => {
    res.json({ settings: readSettings() });
  });

  app.patch('/api/settings', (req, res) => {
    const current = readSettings();
    const body = req.body as Partial<WorkspaceSettings>;
    const updated: WorkspaceSettings = {
      displayName: typeof body.displayName === 'string' && body.displayName.trim() ? body.displayName.trim() : current.displayName,
      email: typeof body.email === 'string' && body.email.trim() ? body.email.trim() : current.email,
      defaultExpiration: body.defaultExpiration && ['24h', '48h', '7d'].includes(body.defaultExpiration)
        ? body.defaultExpiration
        : current.defaultExpiration,
      defaultDownloadLimit:
        body.defaultDownloadLimit === null
          ? null
          : typeof body.defaultDownloadLimit === 'number' && body.defaultDownloadLimit > 0
            ? Math.floor(body.defaultDownloadLimit)
            : current.defaultDownloadLimit,
      requirePasswordByDefault:
        typeof body.requirePasswordByDefault === 'boolean'
          ? body.requirePasswordByDefault
          : current.requirePasswordByDefault,
    };
    writeSettings(updated);
    res.json({ settings: updated });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PugyoLink server listening on http://localhost:${PORT}`);
  });
}

startServer();
