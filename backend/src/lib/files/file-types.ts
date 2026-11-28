/**
 * Which files may be uploaded, checked by their real content ("magic bytes"), not
 * just the name or the browser's claim. HTML, SVG, scripts and executables are never
 * accepted: served from our domain they could run code in users' browsers.
 */
export interface AllowedType {
  mime: string;
  ext: string[];
  kind: 'pdf' | 'doc' | 'ppt' | 'sheet' | 'image' | 'video' | 'audio';
  /** Content check on the first bytes. */
  sniff: (b: Buffer) => boolean;
}

const starts = (b: Buffer, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);
const ascii = (b: Buffer, s: string, at = 0) => b.subarray(at, at + s.length).toString('latin1') === s;
const zip = (b: Buffer) => starts(b, [0x50, 0x4b, 0x03, 0x04]); // docx/pptx/xlsx are zip files
const ole = (b: Buffer) => starts(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]); // old .doc/.ppt/.xls
const isoMedia = (b: Buffer) => ascii(b, 'ftyp', 4); // mp4 / m4a / mov

export const ALLOWED_TYPES: AllowedType[] = [
  { mime: 'application/pdf', ext: ['pdf'], kind: 'pdf', sniff: (b) => ascii(b, '%PDF-') },
  { mime: 'image/png', ext: ['png'], kind: 'image', sniff: (b) => starts(b, [0x89, 0x50, 0x4e, 0x47]) },
  { mime: 'image/jpeg', ext: ['jpg', 'jpeg'], kind: 'image', sniff: (b) => starts(b, [0xff, 0xd8, 0xff]) },
  { mime: 'image/webp', ext: ['webp'], kind: 'image', sniff: (b) => ascii(b, 'RIFF') && ascii(b, 'WEBP', 8) },
  { mime: 'image/gif', ext: ['gif'], kind: 'image', sniff: (b) => ascii(b, 'GIF8') },
  { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: ['docx'], kind: 'doc', sniff: zip },
  { mime: 'application/msword', ext: ['doc'], kind: 'doc', sniff: ole },
  { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ext: ['pptx'], kind: 'ppt', sniff: zip },
  { mime: 'application/vnd.ms-powerpoint', ext: ['ppt'], kind: 'ppt', sniff: ole },
  { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: ['xlsx'], kind: 'sheet', sniff: zip },
  { mime: 'application/vnd.ms-excel', ext: ['xls'], kind: 'sheet', sniff: ole },
  { mime: 'video/mp4', ext: ['mp4', 'm4v'], kind: 'video', sniff: isoMedia },
  { mime: 'audio/mpeg', ext: ['mp3'], kind: 'audio', sniff: (b) => ascii(b, 'ID3') || starts(b, [0xff, 0xfb]) || starts(b, [0xff, 0xf3]) },
  { mime: 'audio/mp4', ext: ['m4a'], kind: 'audio', sniff: isoMedia },
];

/** Branding (public website) accepts images only. */
export const BRANDING_TYPES = ALLOWED_TYPES.filter((t) => t.kind === 'image');

/**
 * Decide the file's type from its name AND content. Returns null if not allowed
 * or the content doesn't match the extension (e.g. "notes.pdf" that is really HTML).
 */
export function detectType(fileName: string, head: Buffer, allowed = ALLOWED_TYPES): AllowedType | null {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  const t = allowed.find((a) => a.ext.includes(ext));
  return t && t.sniff(head) ? t : null;
}

export const allowedExtensions = (allowed = ALLOWED_TYPES) => allowed.flatMap((t) => t.ext);

/** Safe download name: keeps letters/digits (any script), dots, dashes, spaces. */
export function safeFileName(name: string) {
  const base = name.normalize('NFC').replace(/[\\/]/g, '-').replace(/[^\p{L}\p{N}._ -]+/gu, '').replace(/\s+/g, ' ').trim();
  return (base || 'file').slice(-120);
}
