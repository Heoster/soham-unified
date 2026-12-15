/**
 * Chat attachments — pictures attached to a message in the chat.
 *
 * An attached image is kept as a data URL on the message itself, so it is
 * still there after a reload (chats live in IndexedDB, which has room for it)
 * and nothing has to be uploaded before you can see what you sent.
 *
 * Phones take 4–12 MB photos, which would bloat the chat store, so every image
 * is redrawn on a canvas at a sensible size first. A 4096px photo becomes a
 * ~200 KB JPEG; screenshots and diagrams keep their detail.
 */

import type {MessageAttachment} from './types';

/** Longest side kept when an image is attached. */
const MAX_DIMENSION = 1600;
/** JPEG quality for photos and screenshots alike. */
const JPEG_QUALITY = 0.86;
/**
 * IndexedDB keeps the chat, attachments included, so the total matters more
 * than any single picture. Four full-size photos would be a few MB per message
 * and a long chat would hit the browser's quota (Safari caps a site at ~1 GB,
 * often far less). Instead, an image that would push the message over this
 * becomes a smaller thumbnail: the chat stays usable, and the full-resolution
 * file is still what the user just picked.
 */
const ENCODED_BUDGET_BYTES = 900 * 1024;

/** Anything above this after shrinking is attached uncompressed instead. */
const HARD_LIMIT_BYTES = 6 * 1024 * 1024;

export const ACCEPTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'];

export function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|avif|bmp|heic)$/i.test(file.name);
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
    reader.readAsDataURL(file);
  });
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not decode the image'));
    image.src = source;
  });
}

/**
 * Shrinks an image file to a data URL. Animated GIFs and files the browser
 * cannot decode are passed through untouched so nothing is lost silently.
 */
export async function fileToAttachment(file: File): Promise<MessageAttachment> {
  const original = await readAsDataUrl(file);
  const id = `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  if (file.type === 'image/gif' || file.size > 25 * 1024 * 1024) {
    return {id, name: file.name || 'image.gif', type: file.type || 'image/gif', dataUrl: original, sizeBytes: file.size};
  }

  try {
    const image = await loadImage(original);
    const scale = Math.min(1, MAX_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight));
    if (scale === 1 && original.length < 1.2 * 1024 * 1024) {
      return {id, name: file.name || 'image', type: file.type, dataUrl: original, sizeBytes: file.size};
    }

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const dataUrl = canvas.toDataURL(type, JPEG_QUALITY);
    if (dataUrl.length > HARD_LIMIT_BYTES) {
      return {id, name: file.name || 'image', type: file.type, dataUrl: original, sizeBytes: file.size};
    }
    return {
      id,
      name: file.name || `image.${type === 'image/png' ? 'png' : 'jpg'}`,
      type,
      dataUrl,
      sizeBytes: Math.round((dataUrl.length * 3) / 4),
    };
  } catch {
    return {id, name: file.name || 'image', type: file.type || 'image/png', dataUrl: original, sizeBytes: file.size};
  }
}

/**
 * Shrinks an already-prepared attachment until the whole message fits the
 * budget. Returns the attachment unchanged when it already fits or when the
 * browser cannot decode it.
 */
export async function fitAttachmentsToBudget(
  attachments: MessageAttachment[],
): Promise<MessageAttachment[]> {
  const total = (items: MessageAttachment[]) =>
    items.reduce((sum, item) => sum + item.dataUrl.length, 0);
  if (total(attachments) <= ENCODED_BUDGET_BYTES) return attachments;

  const out: MessageAttachment[] = [];
  for (const attachment of attachments) {
    if (total(out) + attachment.dataUrl.length <= ENCODED_BUDGET_BYTES) {
      out.push(attachment);
      continue;
    }
    try {
      const image = await loadImage(attachment.dataUrl);
      // Halve the longest side until it fits, at most three times.
      let width = image.naturalWidth;
      let height = image.naturalHeight;
      let dataUrl = attachment.dataUrl;
      for (let attempt = 0; attempt < 3 && dataUrl.length > ENCODED_BUDGET_BYTES / 2; attempt += 1) {
        width = Math.max(1, Math.round(width / 2));
        height = Math.max(1, Math.round(height / 2));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) break;
        context.drawImage(image, 0, 0, width, height);
        dataUrl = canvas.toDataURL('image/jpeg', 0.72);
      }
      out.push({
        ...attachment,
        dataUrl,
        type: dataUrl.startsWith('data:image/png') ? 'image/png' : 'image/jpeg',
        sizeBytes: Math.round((dataUrl.length * 3) / 4),
      });
    } catch {
      out.push(attachment);
    }
  }
  return out;
}

/** Picks images out of a drop or paste event, ignoring everything else. */
export function imageFilesFrom(data: DataTransfer | null): File[] {
  if (!data) return [];
  return Array.from(data.files ?? []).filter(isImageFile).slice(0, 4);
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
