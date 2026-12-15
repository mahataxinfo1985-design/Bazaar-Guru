import { Directory, File, Paths } from 'expo-file-system';
import * as LegacyFileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function base64ToUint8Array(base64: string): Uint8Array {
  const clean = String(base64 || '')
    .replace(/^data:[^;]+;base64,/, '')
    .replace(/[^A-Za-z0-9+/=]/g, '');

  const len = clean.length;
  if (!len) return new Uint8Array(0);

  let padding = 0;
  if (clean.endsWith('==')) padding = 2;
  else if (clean.endsWith('=')) padding = 1;

  const outLen = Math.max(0, Math.floor((len * 3) / 4) - padding);
  const out = new Uint8Array(outLen);

  let byteIdx = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = BASE64_ALPHABET.indexOf(clean[i] || 'A');
    const c1 = BASE64_ALPHABET.indexOf(clean[i + 1] || 'A');
    const c2 = clean[i + 2] === '=' ? 0 : BASE64_ALPHABET.indexOf(clean[i + 2] || 'A');
    const c3 = clean[i + 3] === '=' ? 0 : BASE64_ALPHABET.indexOf(clean[i + 3] || 'A');

    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (byteIdx < outLen) out[byteIdx++] = (triple >> 16) & 0xff;
    if (byteIdx < outLen) out[byteIdx++] = (triple >> 8) & 0xff;
    if (byteIdx < outLen) out[byteIdx++] = triple & 0xff;
  }
  return out;
}

export function sanitizeExportFilename(rawName: string): string {
  const clean = String(rawName || `export_${Date.now()}`)
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+/, '');
  return clean || `export_${Date.now()}`;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triple >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triple >> 12) & 0x3f];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[(triple >> 6) & 0x3f] : '=';
    out += i + 2 < bytes.length ? BASE64_ALPHABET[triple & 0x3f] : '=';
  }
  return out;
}

export async function readPickerFileBytes(uri: string): Promise<Uint8Array> {
  try {
    const f = new File(uri);
    const ab = await f.arrayBuffer();
    return new Uint8Array(ab);
  } catch {
    const b64 = await LegacyFileSystem.readAsStringAsync(uri, {
      encoding: LegacyFileSystem.EncodingType.Base64,
    });
    return base64ToUint8Array(b64);
  }
}

export async function readPickerFileText(uri: string): Promise<string> {
  try {
    const bytes = await readPickerFileBytes(uri);
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return LegacyFileSystem.readAsStringAsync(uri, {
      encoding: LegacyFileSystem.EncodingType.UTF8,
    });
  }
}

/**
 * Writes text, raw Uint8Array bytes, or binary base64 content reliably into Expo's scoped cache/document directory,
 * guaranteeing parent folder creation so Android Expo Go never throws FileNotFoundException (ENOENT).
 */
export async function writeExportFile(params: {
  filename: string;
  base64?: string;
  bytes?: Uint8Array;
  text?: string;
}): Promise<string> {
  const safeName = sanitizeExportFilename(params.filename);
  const payload =
    params.bytes !== undefined
      ? params.bytes
      : params.base64 !== undefined
      ? base64ToUint8Array(params.base64)
      : String(params.text ?? '');

  // Strategy 1: Expo SDK 54+ / 58 native File & Directory API with explicit subdirectory creation
  for (const root of [Paths.cache, Paths.document]) {
    try {
      const exportDir = new Directory(root, 'bg_exports');
      if (!exportDir.exists) {
        exportDir.create({ intermediates: true, idempotent: true });
      }
      const target = new File(exportDir, safeName);
      target.create({ intermediates: true, overwrite: true });
      await target.write(payload);
      return target.uri;
    } catch {
      // fall through to next directory / legacy fallback
    }
  }

  // Strategy 2: Legacy Expo FileSystem with explicit makeDirectoryAsync({ intermediates: true })
  const dirs = [LegacyFileSystem.cacheDirectory, LegacyFileSystem.documentDirectory].filter(
    Boolean
  ) as string[];
  let lastError: unknown = null;

  for (const baseDir of dirs) {
    try {
      const normalized = baseDir.endsWith('/') ? baseDir : `${baseDir}/`;
      const exportFolder = `${normalized}bg_exports/`;
      const info = await LegacyFileSystem.getInfoAsync(exportFolder);
      if (!info.exists) {
        await LegacyFileSystem.makeDirectoryAsync(exportFolder, { intermediates: true });
      }
      const fileUri = `${exportFolder}${safeName}`;
      if (params.bytes !== undefined || params.base64 !== undefined) {
        const b64 = params.base64 ?? uint8ArrayToBase64(params.bytes!);
        await LegacyFileSystem.writeAsStringAsync(fileUri, b64, {
          encoding: LegacyFileSystem.EncodingType.Base64,
        });
      } else {
        await LegacyFileSystem.writeAsStringAsync(fileUri, String(params.text ?? ''), {
          encoding: LegacyFileSystem.EncodingType.UTF8,
        });
      }
      return fileUri;
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Unable to write export file on this device.');
}

/**
 * Copies an existing temporary file (e.g. from expo-print) into our ensured export directory.
 */
export async function ensureReadableExportUri(sourceUri: string, filename: string): Promise<string> {
  const safeName = sanitizeExportFilename(filename);
  try {
    const srcFile = new File(sourceUri);
    const bytes = await srcFile.bytes();
    const exportDir = new Directory(Paths.cache, 'bg_exports');
    if (!exportDir.exists) {
      exportDir.create({ intermediates: true, idempotent: true });
    }
    const target = new File(exportDir, safeName);
    target.create({ intermediates: true, overwrite: true });
    await target.write(bytes);
    return target.uri;
  } catch {
    try {
      const baseDir = LegacyFileSystem.cacheDirectory || LegacyFileSystem.documentDirectory;
      if (baseDir) {
        const folder = `${baseDir.endsWith('/') ? baseDir : `${baseDir}/`}bg_exports/`;
        await LegacyFileSystem.makeDirectoryAsync(folder, { intermediates: true }).catch(() => {});
        const targetUri = `${folder}${safeName}`;
        if (sourceUri !== targetUri) {
          await LegacyFileSystem.copyAsync({ from: sourceUri, to: targetUri });
        }
        return targetUri;
      }
    } catch {
      // return original URI as last resort if readable
    }
    return sourceUri;
  }
}

export async function shareSavedFile(
  fileUri: string,
  options: { mimeType: string; dialogTitle?: string; uti?: string }
): Promise<boolean> {
  if (!(await Sharing.isAvailableAsync())) {
    return false;
  }
  await Sharing.shareAsync(fileUri, {
    mimeType: options.mimeType,
    dialogTitle: options.dialogTitle,
    UTI: options.uti,
  });
  return true;
}
