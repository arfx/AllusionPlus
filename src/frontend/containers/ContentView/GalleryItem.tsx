import fse from 'fs-extra';
import { action } from 'mobx';
import { observer } from 'mobx-react-lite';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ellipsize, humanFileSize } from 'common/fmt';
import { encodeFilePath, isFileExtensionVideo } from 'common/fs';
import { IconButton, IconSet } from 'widgets';
import { useStore } from '../../contexts/StoreContext';
import { ClientFile } from '../../entities/File';
import { usePromise } from '../../hooks/usePromise';
import { CommandDispatcher } from './Commands';
import { getPlaceholderStyle } from '../../image/placeholderStyle';
import { ITransform } from './Masonry/layout-helpers';
import { GalleryVideoPlaybackMode } from 'src/frontend/stores/UiStore';
import { thumbnailMaxSize } from 'common/config';
import { decompressFrames, parseGIF } from 'gifuct-js';
import { IncrementalTagItems } from 'src/frontend/components/FileTagsEditor';

interface ItemProps {
  file: ClientFile;
  mounted: boolean;
  // Will use the original image instead of the thumbnail
  forceNoThumbnail?: boolean;
  hovered?: boolean;
  scrubPosition?: number;
  scrubbing?: boolean;
  galleryVideoPlaybackMode?: GalleryVideoPlaybackMode;
}

interface MasonryItemProps extends ItemProps {
  forceNoThumbnail: boolean;
  transform: ITransform;
}

export const MasonryCell = observer(
  ({
    file,
    mounted,
    forceNoThumbnail,
    transform: [width, height, top, left],
  }: MasonryItemProps) => {
    const { uiStore, fileStore } = useStore();
    const [isHovered, setIsHovered] = useState(false);
    const [scrubPosition, setScrubPosition] = useState(0);
    const [isScrubbing, setIsScrubbing] = useState(false);
    const style = { height, width, transform: `translate(${left}px,${top}px)` };
    const eventManager = useMemo(() => new CommandDispatcher(file), [file]);

    const handleMouseEnter = useCallback((): void => {
      setIsHovered(true);
      setIsScrubbing(false);
    }, []);
    const handleMouseLeave = useCallback((): void => {
      setIsHovered(false);
      setIsScrubbing(false);
      setScrubPosition(0);
    }, []);
    const handleMouseMove = useCallback((event: React.MouseEvent<HTMLDivElement>): void => {
      if (uiStore.galleryVideoPlaybackMode !== 'scrub' || !(isFileExtensionVideo(file.extension) || file.extension === 'gif')) {
        return;
      }
      const bounds = event.currentTarget.getBoundingClientRect();
      if (bounds.width > 0 && bounds.height > 0) {
        const scrubbing = event.clientY - bounds.top >= bounds.height / 2;
        setIsScrubbing(scrubbing);
        if (scrubbing) {
          setScrubPosition(Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)));
        }
      }
    }, [file.extension, uiStore.galleryVideoPlaybackMode]);

    const cellContent = () => (
      <div data-masonrycell aria-selected={uiStore.fileSelection.has(file)} style={style}>
        {uiStore.isRefreshing ? null : renderThumbnailContent()}
      </div>
    );

    const renderThumbnailContent = () => (
      <>
        <div
          className={`thumbnail${file.isBroken ? ' thumbnail-broken' : ''}`}
          style={{ position: 'relative' }}
          onClick={eventManager.select}
          onDoubleClick={eventManager.preview}
          onContextMenu={eventManager.showContextMenu}
          onDragStart={eventManager.dragStart}
          onDragEnter={eventManager.dragEnter}
          onDragOver={eventManager.dragOver}
          onDragLeave={eventManager.dragLeave}
          onDrop={eventManager.drop}
          onDragEnd={eventManager.dragEnd}
          onMouseEnter={
            (uiStore.galleryVideoPlaybackMode === 'hover' || uiStore.galleryVideoPlaybackMode === 'scrub') &&
            (isFileExtensionVideo(file.extension) || file.extension === 'gif')
              ? handleMouseEnter
              : (): void => {}
          }
          onMouseLeave={
            (uiStore.galleryVideoPlaybackMode === 'hover' || uiStore.galleryVideoPlaybackMode === 'scrub') &&
            (isFileExtensionVideo(file.extension) || file.extension === 'gif')
              ? handleMouseLeave
              : (): void => {}
          }
          onMouseMove={uiStore.galleryVideoPlaybackMode === 'scrub' && (isFileExtensionVideo(file.extension) || file.extension === 'gif') ? handleMouseMove : undefined}
        >
          <Thumbnail
            mounted={mounted}
            file={file}
            forceNoThumbnail={forceNoThumbnail}
            hovered={isHovered}
            scrubbing={isScrubbing}
            scrubPosition={scrubPosition}
            galleryVideoPlaybackMode={uiStore.galleryVideoPlaybackMode}
          />
          {uiStore.isAnimatedThumbnailBadgeEnabled && (file.extension === 'gif' || isFileExtensionVideo(file.extension)) && (
            <span
              className="thumbnail-animated-badge"
              title={file.extension === 'gif' ? 'Animated GIF' : 'Video'}
              aria-label={file.extension === 'gif' ? 'Animated GIF' : 'Video'}
              style={{ position: 'absolute', top: 6, right: 6, zIndex: 4, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 3, borderRadius: 3, background: 'rgba(0, 0, 0, 0.7)', color: '#fff', pointerEvents: 'none' }}
            >
              {IconSet.MEDIA}
            </span>
          )}
          {file.hasCustomThumbnail && (
            <div
              className="placeholder-frame"
              style={{ borderColor: getPlaceholderStyle(file.extension).accent }}
            >
              <span
                className="placeholder-frame-badge"
                style={{ backgroundColor: getPlaceholderStyle(file.extension).accent }}
              >
                .{file.extension.toUpperCase()}
              </span>
            </div>
          )}
        </div>
        {file.isBroken === true && !fileStore.showsMissingContent && (
          <IconButton
            className="thumbnail-broken-overlay"
            icon={IconSet.WARNING_BROKEN_LINK}
            onClick={async (e) => {
              e.stopPropagation();
              e.preventDefault();
              await fileStore.fetchMissingFiles();
            }}
            text="This image could not be found. Open the recovery view."
          />
        )}

        {(uiStore.isThumbnailFilenameOverlayEnabled ||
          uiStore.isThumbnailResolutionOverlayEnabled) && (
          <ThumbnailOverlay
            file={file}
            showFilename={uiStore.isThumbnailFilenameOverlayEnabled}
            showResolution={uiStore.isThumbnailResolutionOverlayEnabled}
          />
        )}

        {/* Show tags depending of thumbnailTagOverlayMode */}
        {(uiStore.thumbnailTagOverlayMode === 'all' ||
          (uiStore.thumbnailTagOverlayMode === 'selected' && uiStore.fileSelection.has(file))) &&
          (!mounted ? (
            <span className="thumbnail-tags" />
          ) : (
            <ThumbnailTags file={file} eventManager={eventManager} />
          ))}
      </>
    );
    return cellContent();
  },
);

// TODO: When a filename contains https://x/y/z.abc?323 etc., it can't be found
// e.g. %2F should be %252F on filesystems. Something to do with decodeURI, but seems like only on the filename - not the whole path
export 
/**
 * Derives thumbnail priority from the virtualized Masonry viewport.
 * Visible cells are urgent; overscan cells are speculative. The scheduler
 * reads these attributes so scrolling can reprioritize work without coupling
 * it to React component lifetimes.
 */
const useThumbnailPriority = (fileId: string): 'visible' | 'prefetch' => {
  const [priority, setPriority] = useState<'visible' | 'prefetch'>('visible');
  const priorityRef = useRef<'visible' | 'prefetch'>('visible');

  useEffect(() => {
    const gallery = document.querySelector('.masonry');
    if (!gallery) return;

    const update = () => {
      const cell = gallery.querySelector<HTMLElement>(`[data-masonrycell] [data-file-id="${fileId}"]`)?.closest('[data-masonrycell]') as HTMLElement | null;
      if (!cell) return;
      const visible = cell.getBoundingClientRect();
      const viewport = gallery.getBoundingClientRect();
      const isVisible = visible.bottom > viewport.top && visible.top < viewport.bottom && visible.right > viewport.left && visible.left < viewport.right;
      const nextPriority = isVisible ? 'visible' : 'prefetch';
      if (priorityRef.current !== nextPriority) {
        priorityRef.current = nextPriority;
        setPriority(nextPriority);
      }
    };

    update();
    gallery.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      gallery.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [fileId]);

  return priority;
};

const Thumbnail = observer(
  ({ file, mounted, forceNoThumbnail, hovered, scrubbing = false, scrubPosition = 0, galleryVideoPlaybackMode }: ItemProps) => {
    const thumbnailPriority = useThumbnailPriority(file.id);
    const { uiStore, imageLoader } = useStore();
    const { thumbnailPath, isBroken } = file;
    const [isPlaying, setIsPlaying] = useState<boolean | undefined>(undefined);
    const [useVideo, setUseVideo] = useState<boolean>(false);
    // This will check whether a thumbnail exists, generate it if needed
    // this arguments work as dependencies to re-execute the promise
    const imageSource = usePromise(
      file,
      isBroken,
      mounted,
      thumbnailPath, // dependency to re-execute
      uiStore.isList || (!forceNoThumbnail && !isPlaying),
      async (file, isBroken, mounted, thumbnailPath, useThumbnail) => {
        // If it is broken, only show thumbnail if it exists.
        if (!mounted || isBroken === true) {
          // fse.pathExists doesn't work if the path have url parameters
          if (await fse.pathExists(thumbnailPath.split('?')[0])) {
            return thumbnailPath;
          } else {
            throw new Error('No thumbnail available.');
          }
        }

        if (useThumbnail) {
          //this line will throw an exception if the thumbnail generation gets rejected / throw
          await imageLoader.ensureThumbnail(file, thumbnailPriority);
          return getThumbnail(file);
        } else {
          const src = await imageLoader.getImageSrc(file);
          if (src !== undefined) {
            return src;
          } else {
            throw new Error('No thumbnail available.');
          }
        }
      },
    );

    // Even though all thumbnail errors should be caught in the above usePromise,
    // there is a chance that the image cannot be loaded, and we don't want to show broken image icons
    const fileId = file.id;
    const fileIdRef = useRef(fileId);
    const videoRef = useRef<HTMLVideoElement>(null);
    const thumbnailRef = useRef<HTMLImageElement>(null);
    const [loadError, setLoadError] = useState(false);
    const [loading, setLoading] = useState(true);
    const [videoReady, setVideoReady] = useState(false);
    const [src, setSrc] = useState(thumbnailPath);
    const handleImageError = useCallback(() => {
      if (fileIdRef.current === fileId) {
        setLoadError(true);
      }
    }, [fileId]);
    const handleLoad = useCallback(() => {
      if (fileIdRef.current === fileId) {
        setLoading(false);
        if (videoRef.current) {
          setVideoReady(true);
          videoRef.current.style.setProperty('display', 'block');
          thumbnailRef.current?.style.setProperty('display', 'none');
        }
      }
    }, [fileId]);
    useEffect(() => {
      fileIdRef.current = fileId;
      setLoadError(false);
    }, [fileId]);
    useEffect(() => {
      setVideoReady(false);
    }, [src]);
    useEffect(() => {
      if (imageSource.tag === 'ready') {
        if ('ok' in imageSource.value) {
          setSrc(imageSource.value.ok);
          setUseVideo((isPlaying ?? false) && isFileExtensionVideo(file.extension));
        }
        setLoadError(false);
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [imageSource.tag, imageSource]);

    // Plays and pauses media
    useEffect(() => {
      if (!(file.extension === 'gif' || isFileExtensionVideo(file.extension))) {
        return;
      }
      if (hovered && (file.extension !== 'gif' || !scrubbing)) {
        setIsPlaying(true);
      } else if (isPlaying !== undefined) {
        setIsPlaying(false);
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [file.extension, hovered, scrubbing]);
    useEffect(() => {
      if (!(file.extension === 'gif' || isFileExtensionVideo(file.extension))) {
        return;
      }
      if (galleryVideoPlaybackMode === 'auto') {
        setIsPlaying(true);
      } else if (isPlaying !== undefined) {
        setIsPlaying(false);
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [file.extension, galleryVideoPlaybackMode]);

    const is_lowres = !(file.width > thumbnailMaxSize || file.height > thumbnailMaxSize);
    const is_pixelated = is_lowres && uiStore.upscaleMode === 'pixelated';
    const autoPlay = galleryVideoPlaybackMode === 'auto' ||
      (galleryVideoPlaybackMode === 'hover' && Boolean(hovered)) ||
      (galleryVideoPlaybackMode === 'scrub' && Boolean(hovered) && !scrubbing);

    // In scrub mode, seek to the horizontal mouse position without starting playback.
    useEffect(() => {
      const video = videoRef.current;
      if (galleryVideoPlaybackMode !== 'scrub' || !hovered || !scrubbing || !videoReady || !video || !Number.isFinite(video.duration)) {
        return;
      }
      const targetTime = Math.max(0, Math.min(video.duration - 0.01, video.duration * scrubPosition));
      video.pause();
      if (Math.abs(video.currentTime - targetTime) > 0.04) {
        try {
          video.currentTime = targetTime;
        } catch (error) {
          // Seeking can briefly fail while a video is changing source or loading metadata.
        }
      }
    }, [galleryVideoPlaybackMode, hovered, scrubbing, scrubPosition, src, videoReady]);

    const props = useMemo(() => {
      const props = {
        src: encodeFilePath(src),
        'data-file-id': file.id,
        onError: handleImageError,
        style: is_pixelated ? { imageRendering: 'pixelated' as any } : {},
      };
      if (useVideo) {
        return {
          ...props,
          muted: true,
          loop: true,
          onCanPlay: handleLoad,
          autoPlay: autoPlay,
        };
      } else {
        return {
          ...props,
          alt: '',
          onLoad: handleLoad,
        };
      }
    }, [autoPlay, file.id, handleImageError, handleLoad, is_pixelated, src, useVideo]);

    if (!mounted) {
      return <span className="image-placeholder" />;
    }
    if (loadError) {
      return <span className="image-loading" />;
    }
    if (imageSource.tag === 'ready' && 'err' in imageSource.value) {
      return <span className="image-error" />;
    }
    const isGifScrubbing = galleryVideoPlaybackMode === 'scrub' && hovered && scrubbing && file.extension === 'gif';

    return (
      <>
        {useVideo ? (
          <>
            <video ref={videoRef} {...props} style={{ ...props.style, display: 'none' }} />
            <img
              ref={thumbnailRef}
              src={encodeFilePath(file.thumbnailPath)}
              style={{ ...props.style, display: loading ? 'none' : 'block' }}
            />
          </>
        ) : (
          <>
            <img
              ref={thumbnailRef}
              {...props}
              style={{ ...props.style, display: loading ? 'none' : 'block' }}
            />
            {isGifScrubbing && <GifScrubPreview file={file} position={scrubPosition} />}
          </>
        )}
        {loading && <span className="image-loading" />}
      </>
    );
  },
);


interface GifScrubFrame {
  time: number;
  imageData: ImageData;
}

const GifScrubPreview = ({ file, position }: { file: ClientFile; position: number }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [frames, setFrames] = useState<GifScrubFrame[]>([]);
  const [canvasSize, setCanvasSize] = useState<[number, number]>([0, 0]);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setFrames([]);
    fse.readFile(file.absolutePath).then((buffer) => {
      if (cancelled) return;
      const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
      const gif = parseGIF(arrayBuffer);
      const decodedFrames = decompressFrames(gif, true);
      const width = gif.lsd.width;
      const height = gif.lsd.height;
      if (!width || !height || !decodedFrames.length) return;

      const sourceCanvas = document.createElement('canvas');
      sourceCanvas.width = width;
      sourceCanvas.height = height;
      const sourceContext = sourceCanvas.getContext('2d');
      if (!sourceContext) return;

      const scale = Math.min(1, 384 / Math.max(width, height));
      const outputWidth = Math.max(1, Math.round(width * scale));
      const outputHeight = Math.max(1, Math.round(height * scale));
      const outputCanvas = document.createElement('canvas');
      outputCanvas.width = outputWidth;
      outputCanvas.height = outputHeight;
      const outputContext = outputCanvas.getContext('2d');
      if (!outputContext) return;

      const stride = Math.max(1, Math.ceil(decodedFrames.length / 60));
      const snapshots: GifScrubFrame[] = [];
      let elapsed = 0;
      let previousFrame: (typeof decodedFrames)[number] | null = null;
      let previousRestore: ImageData | null = null;

      decodedFrames.forEach((frame, index) => {
        if (previousFrame) {
          if (previousFrame.disposalType === 2) {
            const previous = previousFrame.dims;
            sourceContext.clearRect(previous.left, previous.top, previous.width, previous.height);
          } else if (previousFrame.disposalType === 3 && previousRestore) {
            sourceContext.putImageData(previousRestore, 0, 0);
          }
        }

        const restoreBeforeDraw = frame.disposalType === 3
          ? sourceContext.getImageData(0, 0, width, height)
          : null;
        const framePatch = new ImageData(frame.patch, frame.dims.width, frame.dims.height);
        sourceContext.putImageData(framePatch, frame.dims.left, frame.dims.top);

        if (index % stride === 0 || index === decodedFrames.length - 1) {
          outputContext.clearRect(0, 0, outputWidth, outputHeight);
          outputContext.drawImage(sourceCanvas, 0, 0, outputWidth, outputHeight);
          snapshots.push({ time: elapsed, imageData: outputContext.getImageData(0, 0, outputWidth, outputHeight) });
        }

        elapsed += Math.max(20, Number(frame.delay) || 100);
        previousFrame = frame;
        previousRestore = restoreBeforeDraw;
      });

      if (!cancelled) {
        setCanvasSize([outputWidth, outputHeight]);
        setDuration(Math.max(1, elapsed));
        setFrames(snapshots);
      }
    }).catch((error) => {
      console.warn('Could not decode GIF for thumbnail scrubbing', error);
    });

    return () => {
      cancelled = true;
    };
  }, [file.absolutePath]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !frames.length || !canvasSize[0] || !canvasSize[1]) return;
    canvas.width = canvasSize[0];
    canvas.height = canvasSize[1];
    const context = canvas.getContext('2d');
    if (!context) return;

    const targetTime = Math.max(0, Math.min(duration - 1, duration * position));
    let selectedFrame = frames[0];
    for (let index = 1; index < frames.length; index++) {
      if (frames[index].time > targetTime) break;
      selectedFrame = frames[index];
    }
    context.putImageData(selectedFrame.imageData, 0, 0);
  }, [canvasSize, duration, frames, position]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none', display: frames.length ? 'block' : 'none' }}
    />
  );
};

const getThumbnail = action((file: ClientFile) => file.thumbnailPath);

export const ThumbnailTags = observer(
  ({ file, eventManager }: { file: ClientFile; eventManager: CommandDispatcher }) => {
    return (
      <span
        className="thumbnail-tags"
        onClick={eventManager.select}
        onDoubleClick={eventManager.preview}
        onContextMenu={eventManager.showContextMenu}
        onDragStart={eventManager.dragStart}
        onDragEnter={eventManager.dragEnter}
        onDragOver={eventManager.dragOver}
        onDragLeave={eventManager.dragLeave}
        onDrop={eventManager.drop}
        onDragEnd={eventManager.dragEnd}
      >
        <IncrementalTagItems
          tags={file.sortedInheritedTags}
          onContextMenu={eventManager.showTagContextMenu}
        />
      </span>
    );
  },
);

/*
const TagWithHint = observer(
  ({
    tag,
    onContextMenu,
  }: {
    tag: ClientTag;
    onContextMenu: (e: MousePointerEvent, tag: ClientTag) => void;
  }) => {
    return (
      <Tag
        text={tag.name}
        color={tag.viewColor}
        isHeader={tag.isHeader}
        tooltip={tag.path
          .map((v) => (v.startsWith('#') ? '&nbsp;<b>' + v.slice(1) + '</b>&nbsp;' : v))
          .join(' › ')}
        onContextMenu={(e) => onContextMenu(e, tag)}
      />
    );
  },
);
*/

const ThumbnailOverlay = ({
  file,
  showFilename,
  showResolution,
}: {
  file: ClientFile;
  showFilename: boolean;
  showResolution: boolean;
}) => {
  const title = `${ellipsize(file.absolutePath, 80, 'middle')}, ${file.width}x${
    file.height
  }, ${humanFileSize(file.size)}`;

  return (
    <div className="thumbnail-overlay" data-tooltip={title} tabIndex={-1} onBlur={deselect}>
      {showFilename && (
        <div className="thumbnail-filename" data-tooltip={title}>
          {file.name}
        </div>
      )}

      {showResolution && (
        <div className="thumbnail-resolution" data-tooltip={title}>
          {file.width}⨯{file.height}
        </div>
      )}
    </div>
  );
};

const deselect = () => {
  const selection = window.getSelection();
  if (selection) {
    selection.removeAllRanges();
  }
};
