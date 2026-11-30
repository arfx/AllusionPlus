import { action, makeObservable, observable, runInAction } from 'mobx';
import { DataStorage } from '../../api/data-storage';
import { ExplorerBookmarkDTO } from '../../api/explorer-bookmark';

class ExplorerBookmarkStore {
  private readonly backend: DataStorage;
  readonly bookmarks = observable<ExplorerBookmarkDTO>([]);

  constructor(backend: DataStorage) {
    this.backend = backend;
    makeObservable(this);
  }

  async init(): Promise<void> {
    const items = await this.backend.fetchExplorerBookmarks();
    items.sort((a, b) => a.index - b.index);
    this.bookmarks.replace(items);
  }

  @action.bound async save(items: ExplorerBookmarkDTO[]): Promise<void> {
    const normalized = items.map((item, index) => ({ ...item, name: item.name.trim(), path: item.path.trim(), index }));
    const duplicatePaths = new Set<string>();
    for (const item of normalized) {
      const key = normalizePath(item.path);
      if (!key || duplicatePaths.has(key)) throw new Error('Folder bookmarks must have unique, non-empty paths.');
      duplicatePaths.add(key);
    }
    await this.backend.saveExplorerBookmarks(normalized);
    runInAction(() => this.bookmarks.replace(normalized));
  }

  @action.bound async upsert(item: ExplorerBookmarkDTO): Promise<void> {
    const key = normalizePath(item.path);
    if (!key) throw new Error('Cannot save an empty Explorer folder path.');
    const items = this.bookmarks.slice();
    const existing = items.findIndex((entry) => normalizePath(entry.path) === key);
    if (existing >= 0) items[existing] = { ...items[existing], name: item.name, path: item.path.trim(), includeSubfolders: item.includeSubfolders };
    else items.push({ ...item, path: item.path.trim(), index: items.length });
    await this.save(items);
  }

  @action.bound async remove(id: string): Promise<void> {
    await this.save(this.bookmarks.filter((item) => item.id !== id));
  }
}

const normalizePath = (path: string) => path.trim().replace(/[\\\\/]+$/, '').toLocaleLowerCase();
export default ExplorerBookmarkStore;
