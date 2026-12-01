import fse from 'fs-extra';

import { thumbnailFormat, thumbnailMaxSize } from 'common/config';
import { IThumbnailMessage, IThumbnailMessageResponse } from '../image/ThumbnailGeneration';
import { recordPerf, recordPerfEvent } from '../../../common/perf';

// TODO: Merge this with the generateThumbnail func from frontend/image/utils.ts, it's duplicate code
const generateThumbnailData = async (
  filePath: string,
  imageBitmap?: ImageBitmap,
): Promise<ArrayBuffer | null> => {
  let inputBuffer: Buffer | null = null;
  let inputBlob: Blob | null = null;
  let img: ImageBitmap | null = null;
  let canvas: OffscreenCanvas | null = null;
  let thumbBlob: Blob | null = null;
  let ownsImageBitmap = false;
  const operationStartedAt = performance.now();
  recordPerfEvent('thumbnail', 'decodeStarted');

  try {
    if (imageBitmap !== undefined) {
      img = imageBitmap;
      ownsImageBitmap = true;
    } else {
      const readStartedAt = performance.now();
      inputBuffer = await fse.readFile(filePath);
      recordPerf('thumbnail.fileRead', performance.now() - readStartedAt);
      const decodeStartedAt = performance.now();
      inputBlob = new Blob([inputBuffer]);
      img = await createImageBitmap(inputBlob);
      recordPerf('thumbnail.decode', performance.now() - decodeStartedAt);
    }

    let width = img.width;
    let height = img.height;
    const isLowRes = !(width > thumbnailMaxSize || height > thumbnailMaxSize);
    if (!isLowRes) {
      if (img.width >= img.height) {
        width = thumbnailMaxSize;
        height = Math.max(1, Math.round((thumbnailMaxSize * img.height) / img.width));
      } else {
        height = thumbnailMaxSize;
        width = Math.max(1, Math.round((thumbnailMaxSize * img.width) / img.height));
      }
    }

    canvas = new OffscreenCanvas(width, height);
    const ctx2D = canvas.getContext('2d');
    if (!ctx2D) {
      console.warn('No canvas context 2D (should never happen)');
      return null;
    }

    ctx2D.imageSmoothingEnabled = !isLowRes;
    ctx2D.imageSmoothingQuality = !isLowRes ? 'high' : 'low';
    ctx2D.drawImage(img, 0, 0, width, height);

    thumbBlob = await canvas.convertToBlob({
      type: `image/${thumbnailFormat}`,
      quality: isLowRes ? 1 : 0.75,
    });
    const buffer = await thumbBlob.arrayBuffer();
    recordPerf('thumbnail.thumbnailBuild', performance.now() - operationStartedAt);
    recordPerfEvent('thumbnail', 'generated');
    return buffer;
  } catch (error) {
    recordPerfEvent('thumbnail', 'decodeFailed');
    console.error('Error generating thumbnail data:', error);
    return null;
  } finally {
    if (ownsImageBitmap) {
      try {
        img?.close();
      } catch (error) {
        console.warn('Failed to close ImageBitmap:', error);
      }
    }
    inputBuffer = null;
    inputBlob = null;
    canvas = null;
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
  const cacheCheckStartedAt = performance.now();
  if (await fse.pathExists(thumbnailFilePath)) {
    recordPerf('thumbnail.cacheCheck', performance.now() - cacheCheckStartedAt);
    recordPerfEvent('thumbnail', 'cacheHits');
    return thumbnailFilePath;
  }
  recordPerf('thumbnail.cacheCheck', performance.now() - cacheCheckStartedAt);
  recordPerfEvent('thumbnail', 'cacheMisses');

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
  if (active.has(String(fileId))) {
    imageBitmap?.close();
    return;
  }
  active.add(String(fileId));
  try {
    const processStartedAt = performance.now();
    const thumbnailPath = await generateAndStoreThumbnail(filePath, thumbnailFilePath, imageBitmap);
    recordPerf('thumbnail.workerJob', performance.now() - processStartedAt);
    const response: IThumbnailMessageResponse = {
      fileId,
      thumbnailPath,
    };
    ctx.postMessage(response);
  } catch (error) {
    console.error('Could not generate image thumbnail', filePath, error);
    ctx.postMessage({ fileId, thumbnailPath: '' });
  } finally {
    // The bitmap is transferred to this worker. Close it even on cache hits or errors.
    imageBitmap?.close();
    active.delete(String(fileId));
  }
}

// Respond to messages from the main-thread scheduler.
ctx.addEventListener('message', async (event) => {
  if (event.data?.type === 'cancel') return;
  await processMessage(event.data as IThumbnailMessage);
});
