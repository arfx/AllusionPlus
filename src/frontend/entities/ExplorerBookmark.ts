export interface ExplorerBookmark {
  id: string;
  name: string;
  path: string;
  includeSubfolders: boolean;
}

const STORAGE_KEY = 'allusion-explorer-bookmarks';
export const EXPLORER_BOOKMARKS_CHANGED = 'allusion-explorer-bookmarks-changed';

export const getExplorerBookmarks = (): ExplorerBookmark[] => {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(value)
      ? value.filter(
          (item): item is ExplorerBookmark =>
            !!item &&
            typeof item.id === 'string' &&
            typeof item.name === 'string' &&
            typeof item.path === 'string' &&
            typeof item.includeSubfolders === 'boolean',
        )
      : [];
  } catch {
    return [];
  }
};

export const saveExplorerBookmarks = (bookmarks: ExplorerBookmark[]): void => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(bookmarks));
  window.dispatchEvent(new Event(EXPLORER_BOOKMARKS_CHANGED));
};

/** Add a folder bookmark, updating an existing entry for the same path instead of duplicating it. */
export const upsertExplorerBookmark = (bookmark: ExplorerBookmark): ExplorerBookmark => {
  const normalizedPath = bookmark.path.trim().replace(/[\\/]+$/, '').toLocaleLowerCase();
  if (!normalizedPath) {
    throw new Error('Cannot save an empty Explorer folder path.');
  }

  const bookmarks = getExplorerBookmarks();
  const existingIndex = bookmarks.findIndex(
    (item) => item.path.trim().replace(/[\\/]+$/, '').toLocaleLowerCase() === normalizedPath,
  );
  const savedBookmark = existingIndex >= 0
    ? { ...bookmarks[existingIndex], includeSubfolders: bookmark.includeSubfolders }
    : { ...bookmark, path: bookmark.path.trim() };

  if (existingIndex >= 0) {
    bookmarks.splice(existingIndex, 1, savedBookmark);
  } else {
    bookmarks.push(savedBookmark);
  }

  saveExplorerBookmarks(bookmarks);
  return savedBookmark;
};

export const EXPLORER_REVEAL_FOLDER = 'allusion-explorer-reveal-folder';
