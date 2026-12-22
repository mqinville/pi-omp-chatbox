import { readFileSync, statSync } from "node:fs";
import { getImageDimensions } from "@earendil-works/pi-tui";

export const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

export interface LoadedImage {
	data: string;
	mimeType: string;
	width?: number;
	height?: number;
}

export function detectMime(bytes: Uint8Array): string | undefined {
	const b = bytes;
	if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
	if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
	if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
	if (
		b.length >= 12 &&
		b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
		b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
	)
		return "image/webp";
	return undefined;
}

/** Read an image file (png, jpeg, gif, webp). Throws with a readable message. */
export function loadImageFile(path: string): LoadedImage {
	const info = statSync(path);
	if (!info.isFile()) throw new Error(`${path} is not a file`);
	if (info.size > MAX_IMAGE_BYTES) throw new Error(`${path} is larger than 50 MB`);
	const bytes = readFileSync(path);
	const mimeType = detectMime(bytes);
	if (!mimeType) throw new Error(`${path} is not a PNG, JPEG, GIF or WebP image`);
	const data = bytes.toString("base64");
	let dims: { widthPx: number; heightPx: number } | null = null;
	try {
		dims = getImageDimensions(data, mimeType);
	} catch {
		dims = null;
	}
	return { data, mimeType, width: dims?.widthPx, height: dims?.heightPx };
}
