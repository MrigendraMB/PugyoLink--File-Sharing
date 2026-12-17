# PugyoLink

PugyoLink is a secure, temporary file-sharing web application built with React, TypeScript, Tailwind CSS, Express, Supabase PostgreSQL & Auth (Google Sign-In), and Backblaze B2 S3-compatible private storage.

## Quick Start

### Preview Mode (No Cloud Secrets Required)

```bash
npm install
npm run dev
```

Runs on `http://localhost:3000` in `APP_MODE=preview` using an isolated local `.pugyolink_data/preview/` adapter.

### Production Mode

1. Copy `.env.example` to `.env` and populate all `APP_MODE=production`, Supabase, and Backblaze B2 secrets.
2. Apply `supabase/migrations/0001_initial_schema.sql` to your Supabase PostgreSQL database.
3. Build and start:

```bash
npm run build
npm start
```

### Tests & Verification

```bash
npm test          # Runs backend security, concurrency, outbox, and migration checks
npm run lint      # Runs TypeScript type-checking (tsc --noEmit)
npm run build     # Builds production Vite bundle
```

## Documentation

- [Architecture Overview](docs/ARCHITECTURE.md)
- [REST API Reference](docs/API.md)
- [Database Schema & RLS](docs/DATABASE.md)
- [Deployment & OAuth/B2 Setup Guide](docs/DEPLOYMENT.md)
