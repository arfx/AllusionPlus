import { observer } from 'mobx-react-lite';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import SysPath from 'path';

import { IconSet } from 'widgets/icons';
import { Menu, MenuItem, useContextMenu } from 'widgets/menus';
import { Toolbar, ToolbarButton } from 'widgets/toolbar';
import MultiSplitPane, { MultiSplitPaneProps } from 'widgets/MultiSplit/MultiSplitPane';
import { useStore } from '../../../contexts/StoreContext';
import { ExplorerDirectoryEntry, EXPLORER_COMPUTER_ROOT, ExplorerScanChunk } from '../../../../ipc/messages';
import { RendererMessenger } from '../../../../ipc/renderer';
import { EXPLORER_REVEAL_FOLDER } from '../../../entities/ExplorerBookmark';
import { generateId } from '../../../../api/id';
import { startExplorerFolderTiming, startExplorerVisibleTileTiming } from '../../../performance/ExplorerPerf';
import './ExplorerPanel.scss';

const EXPLORER_FOLDER_DRAG_TYPE = 'application/x-allusion-explorer-folder';
export const EXPLORER_ADD_LOCATION = 'allusion:explorer-add-location';

type DirectoryState = {
  entries: ExplorerDirectoryEntry[];
  loading: boolean;
  hasSubfolders?: boolean;
  error?: string;
};

type FolderNodeProps = {
  entry: ExplorerDirectoryEntry;
  level: number;
  selectedPath: string;
  revealVersion: number;
  expandedPaths: Set<string>;
  directories: Record<string, DirectoryState>;
  onSelect: (path: string) => void;
  onToggle: (entry: ExplorerDirectoryEntry) => void;
  onContextMenu: (event: React.MouseEvent<HTMLDivElement>, entry: ExplorerDirectoryEntry) => void;
};

const FolderNode = ({
  entry,
  level,
  selectedPath,
  revealVersion,
  expandedPaths,
  directories,
  onSelect,
  onToggle,
  onContextMenu,
}: FolderNodeProps) => {
  const rowRef = useRef<HTMLDivElement>(null);
  const isSelected = selectedPath === entry.path;

  useEffect(() => {
    if (!isSelected || !rowRef.current) return;

    // Scroll only the Explorer tree viewport and align the selected folder
    // near its top. scrollIntoView() can also move outer panel containers.
    const row = rowRef.current;
    const scrollContainer = row.closest('.explorer-folder-tree-scroll') as HTMLElement | null;
    if (!scrollContainer) return;

    const rowTop = row.getBoundingClientRect().top;
    const containerTop = scrollContainer.getBoundingClientRect().top;
    const targetScrollTop = scrollContainer.scrollTop + rowTop - containerTop - 8;

    scrollContainer.scrollTo({
      top: Math.max(0, targetScrollTop),
      behavior: 'smooth',
    });
  }, [isSelected, revealVersion]);

  const isExpanded = expandedPaths.has(entry.path);
  const directory = directories[entry.path];
  const children = directory?.entries.filter((item) => item.isDirectory) ?? [];
  const canExpand = directory ? (!!directory.error || directory.loading || directory.hasSubfolders === true || children.length > 0) : true;

  return (
    <div className="explorer-folder-node">
      <div
        ref={rowRef}
        className={`explorer-folder-row ${isSelected ? 'selected' : ''}`}
        style={{ paddingLeft: level * 14 }}
        onContextMenu={(event) => onContextMenu(event, entry)}
        draggable={entry.path !== EXPLORER_COMPUTER_ROOT}
        onDragStart={(event) => {
          if (entry.path === EXPLORER_COMPUTER_ROOT) { event.preventDefault(); return; }
          event.dataTransfer.setData(EXPLORER_FOLDER_DRAG_TYPE, entry.path);
          event.dataTransfer.effectAllowed = 'copy';
        }}
      >
        <span className="explorer-folder-toggle-slot">
          {canExpand ? (
            <button
              type="button"
              className="explorer-folder-toggle"
              aria-label={isExpanded ? 'Collapse folder' : 'Expand folder'}
              onClick={() => onToggle(entry)}
            >
              {isExpanded ? '▾' : '▸'}
            </button>
          ) : null}
        </span>
        <button
          type="button"
          className="explorer-folder-label"
          title={entry.path}
          onClick={() => onSelect(entry.path)}
        >
          <span className="explorer-folder-icon">{IconSet.FOLDER_CLOSE}</span>
          <span>{entry.name}</span>
        </button>
      </div>
      {isExpanded && canExpand && (
        <div className="explorer-folder-children">
          {!directory && <div className="explorer-tree-message">Loading…</div>}
          {directory?.loading && <div className="explorer-tree-message">Loading…</div>}
          {directory?.error && (
            <div className="explorer-tree-message error">Could not read folder. Select to retry.</div>
          )}
          {children.map((child) => (
            <FolderNode
              key={child.path}
              entry={child}
              level={level + 1}
              selectedPath={selectedPath}
              revealVersion={revealVersion}
              expandedPaths={expandedPaths}
              directories={directories}
              onSelect={onSelect}
              onToggle={onToggle}
              onContextMenu={onContextMenu}
            />
          ))}
        </div>
      )}
    </div>
  );
};

const ExplorerPanel = observer((props: Partial<MultiSplitPaneProps>) => {
  const { uiStore, fileStore, explorerBookmarkStore, locationStore } = useStore();
  const enabledExtensionsKey = locationStore.enabledExtensions.join('|');
  const enabledExtensions = useMemo(() => enabledExtensionsKey.split('|').filter(Boolean), [enabledExtensionsKey]);
  const showContextMenu = useContextMenu();
  const [directories, setDirectories] = useState<Record<string, DirectoryState>>({});
  const directoryCache = useRef(new Map<string, ExplorerDirectoryEntry[]>());
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [isChoosingDirectory, setIsChoosingDirectory] = useState(false);
  const [includeSubfolders, setIncludeSubfolders] = useState(uiStore.explorerIncludeSubfolders);
  const [directoryRefreshVersion, setDirectoryRefreshVersion] = useState(0);
  const [revealVersion, setRevealVersion] = useState(0);
  const scanId = useRef(0);

  useEffect(() => {
    setIncludeSubfolders(uiStore.explorerIncludeSubfolders);
  }, [uiStore.explorerIncludeSubfolders]);

  const bookmarkCurrentFolder = useCallback(() => {
    const path = uiStore.explorerCurrentDirectory;
    if (!path || path === EXPLORER_COMPUTER_ROOT) return;
    const folderName = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
    try {
      void explorerBookmarkStore.upsert({
        id: generateId(),
        name: folderName,
        path,
        includeSubfolders,
        index: explorerBookmarkStore.bookmarks.length,
      }).catch((error) => console.error('Could not save Explorer folder bookmark', path, error));
    } catch (error) {
      console.error('Could not save Explorer folder bookmark', path, error);
    }
  }, [explorerBookmarkStore, includeSubfolders, uiStore]);

  useEffect(() => {
    const toggleRecursive = () => {
      setIncludeSubfolders((current) => {
        const next = !current;
        uiStore.setExplorerIncludeSubfolders(next);
        return next;
      });
    };
    const revealCurrentFolder = () => setRevealVersion((version) => version + 1);
    const bookmarkCurrent = () => bookmarkCurrentFolder();

    window.addEventListener('allusion:explorer-toggle-recursive', toggleRecursive);
    window.addEventListener('allusion:explorer-reveal-current-folder', revealCurrentFolder);
    window.addEventListener('allusion:explorer-bookmark-current-folder', bookmarkCurrent);
    return () => {
      window.removeEventListener('allusion:explorer-toggle-recursive', toggleRecursive);
      window.removeEventListener('allusion:explorer-reveal-current-folder', revealCurrentFolder);
      window.removeEventListener('allusion:explorer-bookmark-current-folder', bookmarkCurrent);
    };
  }, [bookmarkCurrentFolder, uiStore]);

  const readDirectory = useCallback(async (absolutePath: string, forceRefresh = false): Promise<ExplorerDirectoryEntry[]> => {
    const cached = !forceRefresh ? directoryCache.current.get(absolutePath) : undefined;
    if (cached) {
      setDirectories((previous) => ({
        ...previous,
        [absolutePath]: {
          entries: cached,
          loading: false,
          hasSubfolders: cached.some((entry) => entry.isDirectory),
        },
      }));
      return cached;
    }

    setDirectories((previous) => ({
      ...previous,
      [absolutePath]: { ...previous[absolutePath], entries: previous[absolutePath]?.entries ?? [], loading: true },
    }));
    try {
      const entries = await RendererMessenger.explorerReadDirectory(absolutePath, enabledExtensions, forceRefresh);
      directoryCache.current.set(absolutePath, entries);
      setDirectories((previous) => ({
        ...previous,
        [absolutePath]: {
          entries,
          loading: false,
          hasSubfolders: entries.some((entry) => entry.isDirectory),
        },
      }));
      return entries;
    } catch (error) {
      directoryCache.current.delete(absolutePath);
      const message = error instanceof Error ? error.message : String(error);
      setDirectories((previous) => ({
        ...previous,
        [absolutePath]: { entries: [], loading: false, hasSubfolders: false, error: message },
      }));
      return [];
    }
  }, [enabledExtensionsKey]);

  useEffect(() => {
    directoryCache.current.clear();
    setDirectories({});
    setExpandedPaths(new Set([EXPLORER_COMPUTER_ROOT]));
    void readDirectory(EXPLORER_COMPUTER_ROOT);
  }, [readDirectory]);

  useEffect(() => {
    const reveal = (event: Event) => {
      const detail = (event as CustomEvent<{ includeSubfolders?: boolean }>).detail;
      if (typeof detail?.includeSubfolders === 'boolean') {
        setIncludeSubfolders(detail.includeSubfolders);
      }
      // A bookmark can point to the already selected folder. Refresh anyway,
      // otherwise the gallery can remain on the previously active Location.
      setDirectoryRefreshVersion((version) => version + 1);
      setRevealVersion((version) => version + 1);
    };
    window.addEventListener(EXPLORER_REVEAL_FOLDER, reveal);
    return () => window.removeEventListener(EXPLORER_REVEAL_FOLDER, reveal);
  }, []);

  // When a bookmark or external navigation selects a deep folder, reveal its
  // complete path in the tree instead of leaving the selected item hidden.
  const revealRequest = useRef(0);
  useEffect(() => {
    const targetPath = uiStore.explorerCurrentDirectory;
    if (!targetPath || targetPath === EXPLORER_COMPUTER_ROOT) return;
    const requestId = ++revealRequest.current;
    let cancelled = false;

    const normalizePath = (value: string) => {
      const trimmed = value.replace(/[\\/]+$/, '');
      return trimmed || (value.startsWith('/') ? '/' : value);
    };
    const target = normalizePath(targetPath).toLocaleLowerCase();

    const revealPath = async () => {
      // Bookmark paths already provide the ancestry. Load each level concurrently
      // instead of waiting for a slow parent directory before requesting its child.
      const parsed = SysPath.parse(targetPath);
      const rootPath = parsed.root;
      const relative = targetPath.slice(rootPath.length).split(/[\\/]+/).filter(Boolean);
      const ancestorPaths: string[] = rootPath ? [rootPath] : [];
      let currentPath = rootPath;
      for (const segment of relative) {
        currentPath = SysPath.join(currentPath, segment);
        ancestorPaths.push(currentPath);
      }

      await Promise.all([
        readDirectory(EXPLORER_COMPUTER_ROOT),
        ...ancestorPaths.map((path) => readDirectory(path)),
      ]);

      if (!cancelled && revealRequest.current === requestId) {
        setExpandedPaths((previous) => new Set([...previous, EXPLORER_COMPUTER_ROOT, ...ancestorPaths]));
      }
    };

    void revealPath().catch((error) => console.warn('Could not reveal Explorer folder path', targetPath, error));
    return () => {
      cancelled = true;
    };
  }, [readDirectory, revealVersion, uiStore.explorerCurrentDirectory]);

  const handleFolderContextMenu = useCallback((event: React.MouseEvent<HTMLDivElement>, entry: ExplorerDirectoryEntry) => {
    if (entry.path === EXPLORER_COMPUTER_ROOT) return;
    event.preventDefault();
    event.stopPropagation();
    showContextMenu(event.clientX, event.clientY, (
      <Menu>
        <MenuItem
          text="Save to Saved Searches"
          icon={IconSet.FOLDER_CLOSE}
          onClick={() => {
            const folderName = entry.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || entry.path;
            try {
              void explorerBookmarkStore.upsert({
                id: generateId(),
                name: folderName,
                path: entry.path,
                includeSubfolders,
                index: explorerBookmarkStore.bookmarks.length,
              }).catch((error) => console.error('Could not save Explorer folder bookmark', entry.path, error));
            } catch (error) {
              console.error('Could not save Explorer folder bookmark', entry.path, error);
            }
          }}
        />
        <MenuItem text="Add to Locations Library" icon={IconSet.PLUS} onClick={() => window.dispatchEvent(new CustomEvent(EXPLORER_ADD_LOCATION, { detail: { path: entry.path } }))} />
      </Menu>
    ));
  }, [explorerBookmarkStore, includeSubfolders, showContextMenu]);

  const chooseDirectory = useCallback(async () => {
    setIsChoosingDirectory(true);
    try {
      const result = await RendererMessenger.showOpenDialog({
        properties: ['openDirectory'],
      });
      if (!result.canceled && result.filePaths.length > 0) {
        startExplorerFolderTiming(result.filePaths[0]);
        uiStore.removeSearchCriteriaByKey('absolutePath');
        uiStore.setExplorerCurrentDirectory(result.filePaths[0]);
        setDirectoryRefreshVersion((version) => version + 1);
      }
    } catch (error) {
      console.error('Could not choose Explorer directory', error);
    } finally {
      setIsChoosingDirectory(false);
    }
  }, [uiStore]);

  const selectDirectory = useCallback(
    (absolutePath: string) => {
      if (absolutePath === EXPLORER_COMPUTER_ROOT) return;
      // Explorer browsing is independent from Library Location search filters.
      // Remove path filters so the gallery shows the selected Explorer folder.
      uiStore.removeSearchCriteriaByKey('absolutePath');
      uiStore.setExplorerCurrentDirectory(absolutePath);
      setDirectoryRefreshVersion((version) => version + 1);
    },
    [uiStore],
  );

    const toggleFolder = useCallback(
    async (entry: ExplorerDirectoryEntry) => {
      if (expandedPaths.has(entry.path)) {
        setExpandedPaths((previous) => {
          const next = new Set(previous);
          next.delete(entry.path);
          return next;
        });
        return;
      }

      await readDirectory(entry.path, entry.path === EXPLORER_COMPUTER_ROOT);
      // Expand even on errors so the tree can show the retry/error message.
      // Empty folders will naturally lose their expand affordance afterwards.
      setExpandedPaths((previous) => new Set(previous).add(entry.path));
    },
    [expandedPaths, readDirectory],
  );

  useEffect(() => {
    const selectedDirectory = uiStore.explorerCurrentDirectory;
    if (!selectedDirectory) return;
    startExplorerFolderTiming(selectedDirectory);
    const currentScan = ++scanId.current;
    let cancelled = false;
    let chunkBuffer: string[] = [];
    let appendTask: Promise<unknown> = Promise.resolve();
    let fetchTaskId: number | undefined;
    let hasRenderedFirstChunk = false;
    let hasCommittedScan = false;
    const removeChunkListener = RendererMessenger.onExplorerScanChunk((chunk: ExplorerScanChunk) => {
      if (cancelled || chunk.scanId !== currentScan) return;
      if (chunk.paths) {
        chunkBuffer.push(...chunk.paths);
        if (chunkBuffer.length >= 200) {
          const batch = chunkBuffer.splice(0, 200);
          const append = hasCommittedScan;
          hasCommittedScan = true;
          if (!hasRenderedFirstChunk) {
            hasRenderedFirstChunk = true;
            startExplorerVisibleTileTiming(Math.min(batch.length, 30));
          }
          appendTask = appendTask.then(async () => {
            fetchTaskId = await fileStore.setExplorerFiles(batch, append, fetchTaskId);
          });
        }
      }
      if (chunk.error) console.error('Could not load Explorer gallery files', chunk.error);
      if (chunk.done) {
        const remaining = chunkBuffer.splice(0);
        if (remaining.length || !hasCommittedScan) {
          const append = hasCommittedScan;
          hasCommittedScan = true;
          if (!hasRenderedFirstChunk) {
            hasRenderedFirstChunk = true;
            startExplorerVisibleTileTiming(Math.min(remaining.length, 30));
          }
          appendTask = appendTask.then(async () => {
            fetchTaskId = await fileStore.setExplorerFiles(remaining, append, fetchTaskId);
          });
        }
        // Final filtering and sorting happens once, after every streamed batch
        // has been prepared. This avoids repeatedly sorting a growing 30k–100k list.
        appendTask = appendTask.then(() => {
          if (!cancelled) fileStore.finishExplorerScan();
        });
      }
    });
    RendererMessenger.startExplorerScan(selectedDirectory, includeSubfolders, currentScan, enabledExtensions);
    return () => {
      cancelled = true;
      scanId.current += 1;
      RendererMessenger.cancelExplorerScan(currentScan);
      removeChunkListener();
    };
  }, [directoryRefreshVersion, enabledExtensionsKey, fileStore, includeSubfolders, uiStore.explorerCurrentDirectory]);
  const folderTree: ExplorerDirectoryEntry[] = [
    { name: 'Arbeitsplatz', path: EXPLORER_COMPUTER_ROOT, isDirectory: true },
  ];

  return (
    <MultiSplitPane
      id="explorer"
      title="Explorer"
      headerProps={{ className: 'explorer-panel-header' }}
      headerToolbar={
        <Toolbar controls="explorer-panel" isCompact>
          <ToolbarButton
            icon={IconSet.FOLDER_CLOSE}
            text="Choose folder"
            onClick={chooseDirectory}
            disabled={isChoosingDirectory}
            tooltip="Browse without adding this folder as a Location"
          />
          <ToolbarButton
            icon={IconSet.TREE_LIST}
            text={includeSubfolders ? "Recursive: ON" : "Recursive: OFF"}
            pressed={includeSubfolders}
            onClick={() => {
              const next = !includeSubfolders;
              setIncludeSubfolders(next);
              uiStore.setExplorerIncludeSubfolders(next);
            }}
            tooltip="Include files from all nested subfolders. The active state is highlighted."
          />
          <ToolbarButton
            icon={IconSet.SEARCH}
            text={uiStore.explorerSearchInSelectedFolder ? "Search in folder: ON" : "Search in folder: OFF"}
            pressed={uiStore.explorerSearchInSelectedFolder}
            onClick={() => uiStore.setExplorerSearchInSelectedFolder(!uiStore.explorerSearchInSelectedFolder)}
            tooltip="Limit path searches to the currently selected folder. Off keeps path searches global."
          />
          <ToolbarButton
            icon={IconSet.TARGET}
            text="Jump to selected folder"
            onClick={() => setRevealVersion((version) => version + 1)}
            disabled={!uiStore.explorerCurrentDirectory}
            tooltip="Scroll the folder tree to the currently selected folder"
          />
          <ToolbarButton
            icon={IconSet.PLUS}
            text="Bookmark folder"
            onClick={bookmarkCurrentFolder}
            disabled={!uiStore.explorerCurrentDirectory || uiStore.explorerCurrentDirectory === EXPLORER_COMPUTER_ROOT}
            tooltip="Save the current folder in Saved Searches"
          />
        </Toolbar>
      }
      {...props}
    >
      <div className="explorer-browser">
        <aside className="explorer-folder-tree" aria-label="Folder tree">
          <div className="explorer-folder-tree-scroll">
            {folderTree.map((root) => (
              <FolderNode
                key={root.path}
                entry={root}
                level={0}
                selectedPath={uiStore.explorerCurrentDirectory}
                revealVersion={revealVersion}
                expandedPaths={expandedPaths}
                directories={directories}
                onSelect={selectDirectory}
                onToggle={toggleFolder}
                onContextMenu={handleFolderContextMenu}
              />
            ))}
          </div>
        </aside>
      </div>
    </MultiSplitPane>
  );
});

export default ExplorerPanel;
