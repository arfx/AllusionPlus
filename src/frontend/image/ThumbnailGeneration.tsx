import fse from 'fs-extra';
import { action } from 'mobx';
import path from 'path';
import { useEffect } from 'react';

import { thumbnailFormat } from 'common/config';
import { ID } from '../../api/id';
import { ClientFile } from '../entities/File';
import { encodeFilePath, isFileExtensionVideo } from 'common/fs';
import { recordPerfEvent, setPerfGauge } from '../../../common/perf';

export interface IThumbnailMessage {
  filePath: string;
  fileId: ID;
  thumbnailFilePath: string;
  thumbnailFormat: string;
  imageBitmap?: ImageBitmap;
}

export interface IThumbnailMessageResponse {
  fileId: ID;
  thumbnailPath: string;
}

// A centralized, bounded worker pool. All requests are queued here so
// visible work can overtake speculative prefetch work.
const NUM_THUMBNAIL_WORKERS = 4;
const MAX_PENDING_REQUESTS = 2048;
const REQUEST_TIMEOUT_MS = 30000;

type ThumbnailPriority = 'visible' | 'prefetch';
type Callback = (success: boolean) => void;

type PendingRequest = {
  msg: IThumbnailMessage;
  priority: ThumbnailPriority;
  sequence: number;
  dispatched: boolean;
  waitingForVideo: boolean;
  dispatchedWorker?: number;
  timedOut?: boolean;
  callbacks: Callback[];
  timer?: ReturnType<typeof setTimeout>;
  cancelVideo?: () => void;
  element?: HTMLElement;
};

const workers: Worker[] = [];
const workerBusy: boolean[] = [];
const workerCurrentFile: (ID | undefined)[] = [];
let workerCreationError: Error | undefined;
let workerListenerInstalled = false;
const pending = new Map<ID, PendingRequest>();
let nextSequence = 0;
let schedulerInitialized = false;

const finishRequest = (fileId: ID, success: boolean): void => {
  const request = pending.get(fileId);
  if (!request) return;
  if (request.timer !== undefined) clearTimeout(request.timer);
  pending.delete(fileId);
  if (!request.timedOut) {
    request.callbacks.forEach((callback) => callback(success));
  }
  recordPerfEvent('thumbnail', success ? 'requestCompleted' : 'requestFailed');
  setPerfGauge('thumbnail', 'pending', pending.size);
  dispatchRequests();
};

const dispatchRequests = (): void => {
  if (!schedulerInitialized || workerCreationError) return;

  for (let workerIndex = 0; workerIndex < workers.length; workerIndex++) {
    if (workerBusy[workerIndex]) continue;

    const next = [...pending.values()]
      .filter((request) => !request.dispatched && !request.waitingForVideo)
      .sort((a, b) => {
        if (a.priority !== b.priority) return a.priority === 'visible' ? -1 : 1;
        return a.sequence - b.sequence;
      })[0];

    if (!next) return;
    next.dispatched = true;
    next.dispatchedWorker = workerIndex;
    workerBusy[workerIndex] = true;
    workerCurrentFile[workerIndex] = next.msg.fileId;
    recordPerfEvent('thumbnail', 'dispatched');
    try {
      if (next.msg.imageBitmap) {
        workers[workerIndex].postMessage(next.msg, [next.msg.imageBitmap]);
      } else {
        workers[workerIndex].postMessage(next.msg);
      }
    } catch (error) {
      // postMessage only transfers ownership when it succeeds.
      next.msg.imageBitmap?.close();
      console.error('Could not dispatch thumbnail request', error);
      handleWorkerResponse(workerIndex, next.msg.fileId, false);
    }
  }
};

const handleWorkerResponse = (workerIndex: number, fileId: ID, success: boolean): void => {
  workerBusy[workerIndex] = false;
  workerCurrentFile[workerIndex] = undefined;
  finishRequest(fileId, success);
};

/**
 * Generate one thumbnail. Concurrent requests for the same file are shared.
 * Visible requests take precedence over queued prefetch requests.
 */
export const generateThumbnailUsingWorker = action(
  async (
    file: ClientFile,
    thumbnailFilePath: string,
    timeoutReject = true,
    timeout = REQUEST_TIMEOUT_MS,
    priority: ThumbnailPriority = 'visible',
    element?: HTMLElement,
  ): Promise<void> => {
    const existing = pending.get(file.id);
    if (existing) {
      if (existing.timedOut) {
        return Promise.reject(new Error('Thumbnail generation already timed out'));
      }
      recordPerfEvent('thumbnail', 'deduplicated');
      if (priority === 'visible') existing.priority = 'visible';
      return new Promise<void>((resolve, reject) => {
        existing.callbacks.push((success) =>
          success ? resolve() : reject(new Error('Thumbnail generation failed')),
        );
      });
    }

    if (pending.size >= MAX_PENDING_REQUESTS && priority !== 'visible') {
      recordPerfEvent('thumbnail', 'prefetchDropped');
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const msg: IThumbnailMessage = {
        filePath: file.absolutePath,
        thumbnailFilePath,
        thumbnailFormat,
        fileId: file.id,
      };

      const request = {
        msg,
        priority,
        sequence: nextSequence++,
        dispatched: false,
        waitingForVideo: isFileExtensionVideo(file.extension),
        element,
        callbacks: [
          (success: boolean) =>
            success ? resolve() : reject(new Error('Thumbnail generation failed')),
        ],
      } as Omit<PendingRequest, 'timer'> & { timer?: ReturnType<typeof setTimeout> };

      request.timer = setTimeout(() => {
        const current = pending.get(file.id);
        if (!current) return;
        current.cancelVideo?.();

        // Do not free an active worker on timeout; its decoder is not cancellable.
        // Freeing it early would allow unbounded concurrent decoding under repeated timeouts.
        if (current.dispatchedWorker === undefined) {
          finishRequest(file.id, !timeoutReject);
        } else {
          current.timedOut = true;
          current.callbacks.forEach((callback) => callback(!timeoutReject));
          current.callbacks = [];
          if (current.timer !== undefined) clearTimeout(current.timer);
        }
      }, timeout);

      pending.set(file.id, request);
      setPerfGauge('thumbnail', 'pending', pending.size);
      recordPerfEvent('thumbnail', priority === 'visible' ? 'visibleQueued' : 'prefetchQueued');

      if (isFileExtensionVideo(file.extension)) {
        let cancelled = false;
        request.cancelVideo = () => {
          cancelled = true;
        };
        generateVideoThumbnailBitmap(file.absolutePath)
          .then((bitmap) => {
            const current = pending.get(file.id);
            if (!current || cancelled) {
              bitmap.close();
              return;
            }
            current.cancelVideo = undefined;
            current.msg.imageBitmap = bitmap;
            current.waitingForVideo = false;
            dispatchRequests();
          })
          .catch(() => {
            if (!cancelled) finishRequest(file.id, false);
          });
      }

      dispatchRequests();
    });
  },
);

/** Install the app-wide worker pool once; React remounts must not terminate in-flight jobs. */
export const updatePendingThumbnailPriorities = (viewport: HTMLElement): void => {
  const viewportRect = viewport.getBoundingClientRect();
  let changed = false;
  for (const request of pending.values()) {
    if (request.dispatched || !request.element) continue;
    const rect = request.element.getBoundingClientRect();
    const visible =
      rect.bottom > viewportRect.top &&
      rect.top < viewportRect.bottom &&
      rect.right > viewportRect.left &&
      rect.left < viewportRect.right;
    const nextPriority: ThumbnailPriority = visible ? 'visible' : 'prefetch';
    if (request.priority !== nextPriority) {
      request.priority = nextPriority;
      changed = true;
    }
  }
  if (changed) dispatchRequests();
};

export const useWorkerListener = (): void => {
  useEffect(() => {
    if (workerListenerInstalled) return;

    try {
      for (let i = 0; i < NUM_THUMBNAIL_WORKERS; i++) {
        const worker = new Worker(
          new URL('src/frontend/workers/thumbnailGenerator.worker', import.meta.url),
        );
        workers.push(worker);
        workerBusy.push(false);
        workerCurrentFile.push(undefined);
      }
    } catch (error) {
      workerCreationError = error instanceof Error ? error : new Error(String(error));
      console.error('Could not initialize thumbnail workers', workerCreationError);
      for (const fileId of Array.from(pending.keys())) finishRequest(fileId, false);
      return;
    }

    workers.forEach((worker, workerIndex) => {
      worker.onmessage = (event: MessageEvent<IThumbnailMessageResponse>) => {
        handleWorkerResponse(workerIndex, event.data.fileId, Boolean(event.data.thumbnailPath));
      };
      worker.onerror = (error) => {
        console.error('Could not generate thumbnail', `worker ${workerIndex}`, error);
        const fileId = workerCurrentFile[workerIndex];
        if (fileId !== undefined) {
          handleWorkerResponse(workerIndex, fileId, false);
        } else {
          workerBusy[workerIndex] = false;
          dispatchRequests();
        }
      };
    });

    workerListenerInstalled = true;
    schedulerInitialized = true;
    dispatchRequests();
  }, []);
};

// Moves all thumbnail files from one directory to another
export const moveThumbnailDir = async (sourceDir: string, targetDir: string) => {
  if (!(await fse.pathExists(sourceDir)) || !(await fse.pathExists(targetDir))) {
    console.log('Source or target directory does not exist for moving thumbnails');
    return;
  }

  console.log('Moving thumbnails from ', sourceDir, ' to ', targetDir);

  const files = await fse.readdir(sourceDir);
  for (const file of files) {
    if (file.endsWith(thumbnailFormat)) {
      const oldPath = path.join(sourceDir, file);
      const newPath = path.join(targetDir, file);
      await fse.move(oldPath, newPath);
    }
  }
};

const generateVideoThumbnailBitmap = async (videoPath: string): Promise<ImageBitmap> => {
  const video = document.createElement('video');
  try {
    video.src = encodeFilePath(videoPath);
    video.muted = true;
    video.playsInline = true;
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => {
        video.currentTime = 0;
      };
      video.onseeked = () => {
        video.oncanplay = () => resolve();
      };
      video.onerror = () => reject(new Error('Error loading video for thumbnail'));
    });
    let bitmap = await createImageBitmap(video);
    // Avoid bad thumbnails.
    // If the frame is mostly in a single color (e.g., solid color, blank frame, fade-in transition)
    // generate the bitmap from the middle of the video
    if (isFrameMonotone(bitmap)) {
      video.currentTime = video.duration / 2;
      await new Promise<void>((resolve) => {
        video.onseeked = async () => resolve();
      });
      bitmap.close();
      bitmap = await createImageBitmap(video);
    }
    return bitmap;
  } catch (error) {
    throw error;
  } finally {
    // Cleanup video element with delay to prevent the ImageBitmap to lose the thumbnail information.
    setTimeout(() => {
      video.src = '';
      video.removeAttribute('src');
    }, 10000);
  }
};

/**
 * Check if an ImageBitmap frame is approximately monotone.
 *
 * @param bitmap - The input ImageBitmap to analyze.
 * @param bucketBits - Number of bits kept per channel (default: 4). Lower values mean fewer distinct buckets (more aggressive grouping).
 * @param sampleStep - How many pixels to skip between samples (default: 10). Higher values mean faster processing but less accuracy.
 * @param dominanceThreshold - The fraction of the frame a single bucket must occupy to consider it monotone (default: 0.95).
 * @returns `true` if the frame is considered monotone, `false` otherwise.
 */
const isFrameMonotone = (
  bitmap: ImageBitmap,
  bucketBits = 4,
  sampleStep = 10,
  dominanceThreshold = 0.95,
): boolean => {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('No canvas context 2D (should never happen)');
  }
  ctx.drawImage(bitmap, 0, 0);
  const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);

  const histogram = new Map<number, number>();
  const shift = 8 - bucketBits;
  const step = 4 * sampleStep;
  let total = 0;
  for (let i = 0; i < data.length; i += step) {
    const r = data[i] >> shift;
    const g = data[i + 1] >> shift;
    const b = data[i + 2] >> shift;
    const key = (r << (2 * bucketBits)) | (g << bucketBits) | b;
    histogram.set(key, (histogram.get(key) || 0) + 1);
    total++;
  }

  // find the most frequent bucket
  let maxCount = 0;
  for (const count of histogram.values()) {
    if (count > maxCount) {
      maxCount = count;
    }
  }
  // if a single bucket exceeds the threshold consider the frame as monotone
  return maxCount / total >= dominanceThreshold;
};
