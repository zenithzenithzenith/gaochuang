import { composeKuaishouCaption } from './video-adapters';
import { markdownInlineToPlainText, markdownToPlainText } from './markdown-plain';

/** Confirmed in the current photo composer; the video description is a separate limit. */
export const KUAISHOU_PHOTO_CAPTION_MAX = 500;
export const KUAISHOU_PHOTO_COMPRESS_TARGET_MIN = 470;
export const KUAISHOU_PHOTO_COMPRESS_TARGET_MAX = 490;

/** Use the stricter UTF-16 count, matching the adapter's check for site inputs. */
export function kuaishouPhotoCaptionLength(title: string, body: string): number {
  return composeKuaishouCaption(title, body).length;
}

/** Local Markdown-stripped title & body used for Kuaishou photo length calculation and web fill. */
export function kuaishouPhotoPlainText(title: string, body: string): { title: string; body: string; caption: string; length: number } {
  const plainTitle = markdownInlineToPlainText(title);
  const plainBody = markdownToPlainText(body);
  const caption = composeKuaishouCaption(plainTitle, plainBody);
  return { title: plainTitle, body: plainBody, caption, length: caption.length };
}
