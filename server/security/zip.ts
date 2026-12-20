import path from 'node:path';
import JSZip from 'jszip';

export interface ValidatedZipFile {
  relativePath: string;
  content: Buffer;
  contentType: string;
  size: number;
}

export interface ZipValidationResult {
  files: ValidatedZipFile[];
  totalBytes: number;
  skippedFiles: string[];
  strippedPrefix: string | null;
  detectedFramework: string;
}

export interface ZipLimits {
  maxArchiveBytes: number;
  maxExtractedBytes: number;
  maxFiles: number;
}

const BLOCKED_EXTENSIONS = new Set([
  '.php',
  '.phtml',
  '.php3',
  '.php4',
  '.php5',
  '.asp',
  '.aspx',
  '.jsp',
  '.jspx',
  '.cgi',
  '.pl',
  '.py',
  '.rb',
  '.sh',
  '.bash',
  '.zsh',
  '.bat',
  '.cmd',
  '.ps1',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.msi',
  '.dmg',
  '.jar',
  '.war',
  '.pem',
  '.key',
  '.crt',
  '.p12',
  '.pfx',
]);

const BLOCKED_FILENAMES = new Set([
  '.env',
  '.env.local',
  '.env.production',
  '.htaccess',
  '.htpasswd',
  'web.config',
  'id_rsa',
  'id_ed25519',
]);

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.wasm': 'application/wasm',
  '.zip': 'application/zip',
};

export function resolveMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] ?? 'application/octet-stream';
}

export function isZipMagicBytes(buffer: Buffer): boolean {
  if (buffer.length < 4) return false;
  // Standard ZIP signatures: PK\x03\x04 (local header), PK\x05\x06 (empty EOCD), PK\x07\x08 (spanned)
  return (
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    ((buffer[2] === 0x03 && buffer[3] === 0x04) ||
      (buffer[2] === 0x05 && buffer[3] === 0x06) ||
      (buffer[2] === 0x07 && buffer[3] === 0x08))
  );
}

function validateAndNormalizeEntryPath(rawName: string): {
  skip?: boolean;
  path?: string;
  error?: string;
} {
  if (rawName.includes('\0')) {
    return { error: `Unsafe null byte detected in archive path "${rawName}".` };
  }
  if (rawName.includes('\\')) {
    return { error: `Invalid backslash path separator in "${rawName}".` };
  }
  if (rawName.startsWith('/') || /^[a-zA-Z]:/.test(rawName)) {
    return { error: `Absolute path rejected (ZIP Slip protection): "${rawName}".` };
  }

  const segments = rawName.split('/').filter((seg) => seg.length > 0 && seg !== '.');
  if (segments.length === 0) {
    return { skip: true };
  }

  for (const seg of segments) {
    if (seg === '..') {
      return { error: `Path traversal rejected (ZIP Slip protection): "${rawName}".` };
    }
    if (seg.length > 180) {
      return { error: `Filename segment exceeds safe length limit in "${rawName}".` };
    }
  }

  // Safely skip OS metadata directories
  if (segments[0] === '__MACOSX' || segments[0] === '.git' || segments[segments.length - 1] === '.DS_Store') {
    return { skip: true };
  }

  const normalized = path.posix.normalize(segments.join('/'));
  if (normalized.startsWith('..') || normalized.startsWith('/')) {
    return { error: `Normalized path escapes archive root: "${rawName}".` };
  }

  const baseName = path.posix.basename(normalized).toLowerCase();
  if (BLOCKED_FILENAMES.has(baseName)) {
    return { error: `Restricted configuration or secret file rejected: "${normalized}".` };
  }

  const ext = path.posix.extname(baseName);
  if (ext && BLOCKED_EXTENSIONS.has(ext)) {
    return {
      error: `Unsafe executable or server-side file type rejected (${ext}): "${normalized}". Only static web assets are allowed.`,
    };
  }

  return { path: normalized };
}

function detectFrameworkFromFiles(paths: string[], indexHtml: string): string {
  const lower = paths.map((p) => p.toLowerCase());
  if (lower.some((p) => p.startsWith('_next/'))) return 'Next.js Export';
  if (lower.some((p) => p.startsWith('_astro/'))) return 'Astro Static';
  if (lower.some((p) => p.startsWith('assets/') && /index-[a-z0-9_-]+\.js$/.test(p))) return 'Vite / React';
  if (indexHtml.includes('__NEXT_DATA__')) return 'Next.js Export';
  if (indexHtml.includes('data-reactroot') || indexHtml.includes('id="root"')) return 'React SPA';
  if (lower.some((p) => p.endsWith('.js') || p.endsWith('.mjs'))) return 'HTML / CSS / JS';
  if (lower.some((p) => p.endsWith('.css'))) return 'HTML / CSS';
  return 'Static HTML';
}

function inspectRawZipEntryNames(buffer: Buffer): void {
  // Scan raw ZIP local file headers (PK\x03\x04) and central directory headers (PK\x01\x02)
  // BEFORE JSZip.loadAsync, because JSZip silently strips "../" segments when loading.
  let offset = 0;
  let inspectedCount = 0;

  while (offset + 4 <= buffer.length) {
    const sig = buffer.readUInt32LE(offset);

    if (sig === 0x04034b50 && offset + 30 <= buffer.length) {
      // Local file header
      const nameLen = buffer.readUInt16LE(offset + 26);
      const extraLen = buffer.readUInt16LE(offset + 28);
      const nameStart = offset + 30;
      if (nameStart + nameLen > buffer.length) {
        throw new Error('Malformed ZIP local file header detected.');
      }
      const rawName = buffer.subarray(nameStart, nameStart + nameLen).toString('utf8');
      const check = validateAndNormalizeEntryPath(rawName);
      if (check.error) {
        throw new Error(check.error);
      }
      inspectedCount += 1;
      offset = nameStart + nameLen + extraLen;
      continue;
    }

    if (sig === 0x02014b50 && offset + 46 <= buffer.length) {
      // Central directory file header
      const nameLen = buffer.readUInt16LE(offset + 28);
      const extraLen = buffer.readUInt16LE(offset + 30);
      const commentLen = buffer.readUInt16LE(offset + 32);
      const nameStart = offset + 46;
      if (nameStart + nameLen > buffer.length) {
        throw new Error('Malformed ZIP central directory header detected.');
      }
      const rawName = buffer.subarray(nameStart, nameStart + nameLen).toString('utf8');
      const check = validateAndNormalizeEntryPath(rawName);
      if (check.error) {
        throw new Error(check.error);
      }
      inspectedCount += 1;
      offset = nameStart + nameLen + extraLen + commentLen;
      continue;
    }

    offset += 1;
  }

  if (inspectedCount === 0) {
    throw new Error('No valid ZIP entry headers found in archive.');
  }
}

export async function validateAndInspectZip(
  archiveBuffer: Buffer,
  limits: ZipLimits
): Promise<ZipValidationResult> {
  if (!archiveBuffer || archiveBuffer.length === 0) {
    throw new Error('Uploaded archive is empty.');
  }
  if (archiveBuffer.length > limits.maxArchiveBytes) {
    const mb = (limits.maxArchiveBytes / (1024 * 1024)).toFixed(1);
    throw new Error(`Archive exceeds the maximum allowed upload size of ${mb} MB.`);
  }
  if (!isZipMagicBytes(archiveBuffer)) {
    throw new Error('Invalid file format. Please upload a standard .zip archive.');
  }

  // Raw binary header audit prior to JSZip parsing (prevents silent ../ normalization)
  inspectRawZipEntryNames(archiveBuffer);

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(archiveBuffer, { checkCRC32: true });
  } catch {
    throw new Error('Unable to read ZIP archive. The file may be corrupted or encrypted.');
  }

  const rawEntries: { rawName: string; normalized: string; entry: JSZip.JSZipObject }[] = [];
  const skippedFiles: string[] = [];

  for (const [rawName, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const check = validateAndNormalizeEntryPath(rawName);
    if (check.error) {
      throw new Error(check.error);
    }
    if (check.skip || !check.path) {
      skippedFiles.push(rawName);
      continue;
    }
    // Check internal symlink unix attributes if available
    const unixPerms = (entry as unknown as { unixPermissions?: number | null }).unixPermissions;
    if (typeof unixPerms === 'number' && (unixPerms & 0o170000) === 0o120000) {
      throw new Error(`Symbolic links inside ZIP archives are not allowed: "${rawName}".`);
    }
    rawEntries.push({ rawName, normalized: check.path, entry });
    if (rawEntries.length > limits.maxFiles) {
      throw new Error(
        `Archive contains more than the maximum allowed ${limits.maxFiles} files per deployment.`
      );
    }
  }

  if (rawEntries.length === 0) {
    throw new Error('Archive does not contain any deployable static files.');
  }

  // Smart single top-level directory flattening (e.g. "dist/index.html" -> "index.html")
  const hasRootIndex = rawEntries.some((item) => item.normalized.toLowerCase() === 'index.html');
  let strippedPrefix: string | null = null;
  if (!hasRootIndex) {
    const firstSegments = new Set(
      rawEntries.map((item) => (item.normalized.includes('/') ? item.normalized.split('/')[0] : ''))
    );
    if (firstSegments.size === 1) {
      const only = Array.from(firstSegments)[0];
      if (only) {
        const prefix = `${only}/`;
        const nestedHasIndex = rawEntries.some(
          (item) => item.normalized.slice(prefix.length).toLowerCase() === 'index.html'
        );
        if (nestedHasIndex) {
          strippedPrefix = only;
        }
      }
    }
  }

  const seenPaths = new Set<string>();
  const validatedFiles: ValidatedZipFile[] = [];
  let totalBytes = 0;
  let indexHtmlText = '';

  for (const item of rawEntries) {
    let finalRelPath = strippedPrefix
      ? item.normalized.slice(strippedPrefix.length + 1)
      : item.normalized;

    // Normalize index.html casing at root for clean Linux serving
    if (finalRelPath.toLowerCase() === 'index.html') {
      finalRelPath = 'index.html';
    }

    if (!finalRelPath || finalRelPath.includes('..') || finalRelPath.startsWith('/')) {
      throw new Error(`Unsafe file path after archive flattening: "${item.rawName}".`);
    }
    if (seenPaths.has(finalRelPath)) {
      continue;
    }
    seenPaths.add(finalRelPath);

    // Pre-check metadata ratio before full decompression (ZIP bomb mitigation)
    const internalData = (
      item.entry as unknown as {
        _data?: { uncompressedSize?: number; compressedSize?: number };
      }
    )._data;
    const declaredUncompressed = internalData?.uncompressedSize ?? 0;
    const declaredCompressed = Math.max(1, internalData?.compressedSize ?? 1);
    if (declaredUncompressed > limits.maxExtractedBytes) {
      throw new Error(`File "${finalRelPath}" exceeds the maximum allowed extracted size.`);
    }
    if (declaredUncompressed > 1024 * 1024 && declaredUncompressed / declaredCompressed > 100) {
      throw new Error(
        `Suspicious compression ratio detected in "${finalRelPath}" (ZIP bomb protection).`
      );
    }

    const content = await item.entry.async('nodebuffer');
    totalBytes += content.length;

    if (totalBytes > limits.maxExtractedBytes) {
      const mb = (limits.maxExtractedBytes / (1024 * 1024)).toFixed(1);
      throw new Error(
        `Extracted website exceeds the maximum allowed size of ${mb} MB (ZIP bomb protection).`
      );
    }

    if (finalRelPath === 'index.html') {
      indexHtmlText = content.toString('utf8').slice(0, 65536);
    }

    validatedFiles.push({
      relativePath: finalRelPath,
      content,
      contentType: resolveMimeType(finalRelPath),
      size: content.length,
    });
  }

  const hasIndex = validatedFiles.some((f) => f.relativePath === 'index.html');
  if (!hasIndex) {
    throw new Error(
      'Missing entry point: index.html was not found at the root of your ZIP archive. Please place index.html directly inside the ZIP (or inside a single top-level folder such as dist/).'
    );
  }

  const detectedFramework = detectFrameworkFromFiles(
    validatedFiles.map((f) => f.relativePath),
    indexHtmlText
  );

  return {
    files: validatedFiles,
    totalBytes,
    skippedFiles,
    strippedPrefix,
    detectedFramework,
  };
}

export function safeResolveWithinBase(baseDir: string, relPath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, relPath);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Resolved path escapes target confinement directory.');
  }
  return resolvedTarget;
}
