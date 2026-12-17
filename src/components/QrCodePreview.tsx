import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QrCodePreviewProps {
  url: string;
}

export function QrCodePreview({ url }: QrCodePreviewProps) {
  const [svgMarkup, setSvgMarkup] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    QRCode.toString(url, {
      type: 'svg',
      margin: 0,
      width: 104,
      color: {
        dark: '#20232A',
        light: '#FFFFFF',
      },
    })
      .then((svg) => {
        if (!cancelled) {
          setSvgMarkup(svg);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSvgMarkup('');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [url]);

  return (
    <div className="flex flex-col items-center gap-2 p-4 rounded border border-light-border dark:border-dark-border bg-light-surface-secondary dark:bg-dark-surface-secondary">
      <div className="p-2 bg-light-surface rounded border border-light-border">
        {svgMarkup ? (
          <div
            className="w-[104px] h-[104px] [&>svg]:w-full [&>svg]:h-full"
            aria-label={`QR code for ${url}`}
            dangerouslySetInnerHTML={{ __html: svgMarkup }}
          />
        ) : (
          <div className="w-[104px] h-[104px] bg-light-surface-secondary flex items-center justify-center font-mono text-mono-sm text-light-muted">
            QR
          </div>
        )}
      </div>
      <span className="font-body text-body-sm text-light-secondary-text dark:text-dark-secondary-text text-center">
        Scan to open on mobile
      </span>
    </div>
  );
}
