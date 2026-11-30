import fse from 'fs-extra';

import { thumbnailFormat, thumbnailMaxSize } from 'common/config';
import { IThumbnailMessage, IThumbnailMessageResponse } from '../image/ThumbnailGeneration';

// TODO: Merge this with the generateThumbnail func from frontend/image/utils.ts, it's duplicate code
const generateThumbnailData = async (
  filePath: string,
  imageBitmap?: ImageBitmap,
): Promise<ArrayBuffer | null> => {
  let inputBuffer = null;
  let inputBlob = null;
  let img = null;
  let canvas = null;
  let ctx2D = null;
  let thumbBlob = null;
  let buffer = null;

  try {
    if (imageBitmap !== undefined) {
      img = imageBitmap;
    } else {
      inputBuffer = await fse.readFile(filePath);
      inputBlob = new Blob([inputBuffer]);
      img = await createImageBitmap(inputBlob);
    }

    // Scale the image so that either width or height becomes `thumbnailMaxSize`
    let width = img.width;
    let height = img.height;
    const isLowRes = !(width > thumbnailMaxSize || height > thumbnailMaxSize);
    if (!isLowRes) {
      if (img.width >= img.height) {
        width = thumbnailMaxSize;
        height = (thumbnailMaxSize * img.height) / img.width;
      } else {
        height = thumbnailMaxSize;
        width = (thumbnailMaxSize * img.width) / img.height;
      }
    }

    canvas = new OffscreenCanvas(width, height);

    ctx2D = canvas.getContext('2d');
    if (!ctx2D) {
      console.warn('No canvas context 2D (should never happen)');
      return null;
    }

    // Todo: Take into account rotation. Can be found with https://www.npmjs.com/package/node-exiftool

    // TODO: Could maybe use https://www.electronjs.org/docs/api/native-image#imageresizeoptions

    ctx2D.imageSmoothingEnabled = !isLowRes;
    ctx2D.imageSmoothingQuality = !isLowRes ? 'high' : 'low';
    ctx2D.drawImage(img, 0, 0, width, height);

    thumbBlob = await canvas.convertToBlob({
      type: `image/${thumbnailFormat}`,
      quality: isLowRes ? 1 : 0.75,
    });
    // TODO: is canvas.toDataURL faster?
    const reader = new FileReaderSync();
    buffer = reader.readAsArrayBuffer(thumbBlob);
    return buffer;
  } catch (error) {
    console.error('Error generating thumbnail data:', error);
    return null;
  } finally {
    // Explicit Memory Deallocation
    if (img) {
      try {
        img.close();
      } catch (e) {
        console.warn('Failed to close ImageBitmap:', e);
      }
    }

    inputBuffer = null;
    inputBlob = null;
    canvas = null;
    ctx2D = null;
    thumbBlob = null;
  }
};

const generateAndStoreThumbnail = async (
  filePath: string,
  thumbnailFilePath: string,
  imageBitmap?: ImageBitmap,
) => {
  // Could already exist: maybe generated in another worker, when use scrolls up/down repeatedly
  // but this doesn't help if we want to deliberately overwrite the thumbnail, but we don't have that currently
  if (await fse.pathExists(thumbnailFilePath)) {
    return thumbnailFilePath;
  }

  let thumbnailData = await generateThumbnailData(filePath, imageBitmap);
  if (thumbnailData) {
    await fse.outputFile(thumbnailFilePath, Buffer.from(thumbnailData));
    return thumbnailFilePath;
  }
  thumbnailData = null;
  return '';
};

// The worker context
const ctx: Worker = self as any;

// One in-flight decode per worker. The main-thread scheduler owns prioritization
// and queue limits, keeping total concurrency bounded and scroll reprioritization global.
const active = new Set<string>();

async function processMessage(data: IThumbnailMessage): Promise<void> {
  const { filePath, thumbnailFilePath, fileId, imageBitmap } = data;
  if (active.has(String(fileId))) return;
  active.add(String(fileId));
  try {
    const thumbnailPath = await generateAndStoreThumbnail(filePath, thumbnailFilePath, imageBitmap);
    const response: IThumbnailMessageResponse = {
      fileId,
      thumbnailPath: thumbnailPath || filePath,
    };
    ctx.postMessage(response);
  } catch (error) {
    console.error('Could not generate image thumbnail', filePath, error);
    ctx.postMessage({ fileId, thumbnailPath: '' });
  } finally {
    active.delete(String(fileId));
  }
}

// Respond to messages from the main-thread scheduler.
ctx.addEventListener('message', async (event) => {
  if (event.data?.type === 'cancel') return;
  await processMessage(event.data as IThumbnailMessage);
});
