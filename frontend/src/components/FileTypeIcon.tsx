import {
  File,
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
} from 'lucide-react';

interface FileTypeIconProps {
  filename: string;
  mimeType?: string;
  className?: string;
}

export function FileTypeIcon({ filename, mimeType = '', className = 'w-5 h-5' }: FileTypeIconProps) {
  const lower = filename.toLowerCase();
  const mime = mimeType.toLowerCase();

  if (lower.endsWith('.pdf') || mime.includes('pdf')) {
    return <FileText className={className} aria-hidden="true" />;
  }
  if (/\.(zip|tar|gz|rar|7z)$/.test(lower) || mime.includes('zip') || mime.includes('archive')) {
    return <FileArchive className={className} aria-hidden="true" />;
  }
  if (/\.(mp4|mov|webm|avi|mkv)$/.test(lower) || mime.startsWith('video/')) {
    return <Film className={className} aria-hidden="true" />;
  }
  if (/\.(jpg|jpeg|png|gif|webp|svg|raw|heic)$/.test(lower) || mime.startsWith('image/')) {
    return <ImageIcon className={className} aria-hidden="true" />;
  }
  if (/\.(mp3|wav|flac|aac|ogg)$/.test(lower) || mime.startsWith('audio/')) {
    return <Music className={className} aria-hidden="true" />;
  }
  if (/\.(csv|xlsx|xls)$/.test(lower)) {
    return <FileSpreadsheet className={className} aria-hidden="true" />;
  }
  if (/\.(ts|tsx|js|jsx|json|py|html|css|md)$/.test(lower)) {
    return <FileCode2 className={className} aria-hidden="true" />;
  }
  if (/\.(doc|docx|txt|rtf)$/.test(lower)) {
    return <FileText className={className} aria-hidden="true" />;
  }
  return <File className={className} aria-hidden="true" />;
}
