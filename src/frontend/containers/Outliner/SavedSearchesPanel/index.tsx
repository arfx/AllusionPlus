import { observable, runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import MultiSplitPane, { MultiSplitPaneProps } from 'widgets/MultiSplit/MultiSplitPane';
import { IconSet } from 'widgets/icons';
import { Menu, MenuItem, useContextMenu } from 'widgets/menus';
import { Dialog } from 'widgets/popovers';
import { Button } from 'widgets/button';
import { Callout } from 'widgets/notifications';
import { Toolbar, ToolbarButton } from 'widgets/toolbar';
import Tree, { ITreeItem, createBranchOnKeyDown } from 'widgets/tree';
import { generateId } from '../../../../api/id';
import { ExplorerBookmark, EXPLORER_BOOKMARKS_CHANGED, EXPLORER_REVEAL_FOLDER, getExplorerBookmarks, saveExplorerBookmarks } from '../../../entities/ExplorerBookmark';
import { FolderBookmarkRemoval, SavedSearchRemoval } from '../../../components/RemovalAlert';
import { useStore } from '../../../contexts/StoreContext';
import { DnDSearchType, SearchDnDProvider, useSearchDnD } from '../../../contexts/TagDnDContext';
import { ClientFileSearchCriteria, CustomKeyDict } from '../../../entities/SearchCriteria';
import {
  ClientFileSearchItem,
  ClientSearchGroup,
  isClientSearchGroup,
} from '../../../entities/SearchItem';
import { useAutorun } from '../../../hooks/mobx';
import SearchItemDialog from '../../AdvancedSearch/SearchItemDialog';
import { IExpansionState } from '../../types';
import { createDragReorderHelper } from '../TreeItemDnD';
import { triggerContextMenuEvent } from '../utils';

// Tooltip info
const enum Tooltip {
  Create = 'Save the current search as a new saved search',
}

interface ITreeData {
  expansion: IExpansionState;
  setExpansion: React.Dispatch<IExpansionState>;
  delete: (location: ClientFileSearchItem) => void;
  edit: (location: ClientFileSearchItem) => void;
  duplicate: (location: ClientFileSearchItem) => void;
  replace: (location: ClientFileSearchItem) => void;
}

const toggleExpansion = (nodeData: ClientFileSearchItem, treeData: ITreeData) => {
  const { expansion, setExpansion } = treeData;
  const id = nodeData.id;
  setExpansion({ ...expansion, [id]: !expansion[id] });
};

const isExpanded = (nodeData: ClientFileSearchItem, treeData: ITreeData) =>
  !!treeData.expansion[nodeData.id];

const customKeys = (
  search: (crits: ClientFileSearchCriteria[] | ClientSearchGroup, searchMatchAny: boolean) => void,
  event: React.KeyboardEvent<HTMLLIElement>,
  nodeData: ClientFileSearchItem | ClientFileSearchCriteria,
  treeData: ITreeData,
) => {
  switch (event.key) {
    case 'F10':
      if (event.shiftKey) {
        triggerContextMenuEvent(event);
      }
      break;

    case 'Enter':
      event.stopPropagation();
      if (nodeData instanceof ClientFileSearchItem) {
        search(nodeData.rootGroup, nodeData.rootGroup.conjunction === 'or');
      } else {
        // TODO: ctrl/shift adds onto search
        search([nodeData], false);
      }
      break;

    case 'Delete':
      if (nodeData instanceof ClientFileSearchItem) {
        event.stopPropagation();
        treeData.delete(nodeData);
      }
      break;

    case 'ContextMenu':
      triggerContextMenuEvent(event);
      break;

    default:
      break;
  }
};

const SearchItemNodeLabel = ({ nodeData, treeData }: { nodeData: any; treeData: any }) => (
  <SearchItemNode nodeData={nodeData} treeData={treeData} />
);

const SearchItemLabel = ({ nodeData, treeData }: { nodeData: any; treeData: any }) => (
  <SearchItem nodeData={nodeData} treeData={treeData} />
);

const mapNode = (node: ClientFileSearchCriteria | ClientSearchGroup): ITreeItem => {
  return {
    id: `${node.id}`,
    nodeData: node,
    label: SearchItemNodeLabel,
    children: isClientSearchGroup(node) ? node.children.map((ch) => mapNode(ch)) : [],
    isExpanded,
  };
};

const mapItem = (item: ClientFileSearchItem): ITreeItem => ({
  id: item.id,
  label: SearchItemLabel,
  nodeData: item,
  children: item.rootGroup.children.map((ch) => mapNode(ch)),
  isExpanded,
});

interface IContextMenuProps {
  searchItem: ClientFileSearchItem;
  onEdit: (searchItem: ClientFileSearchItem) => void;
  onDuplicate: (searchItem: ClientFileSearchItem) => void;
  onReplace: (searchItem: ClientFileSearchItem) => void;
  onDelete: (searchItem: ClientFileSearchItem) => void;
}

const SearchItemContextMenu = observer(
  ({ searchItem, onDelete, onDuplicate, onReplace, onEdit }: IContextMenuProps) => {
    return (
      <Menu>
        <MenuItem text="Edit" onClick={() => onEdit(searchItem)} icon={IconSet.EDIT} />
        <MenuItem
          text="Replace with current search"
          onClick={() => onReplace(searchItem)}
          icon={IconSet.REPLACE}
        />
        <MenuItem text="Duplicate" onClick={() => onDuplicate(searchItem)} icon={IconSet.PLUS} />
        <MenuItem text="Delete" onClick={() => onDelete(searchItem)} icon={IconSet.DELETE} />
      </Menu>
    );
  },
);

const DnDHelper = createDragReorderHelper('saved-searches-dnd-preview', DnDSearchType);

const SearchItem = observer(
  ({ nodeData, treeData }: { nodeData: ClientFileSearchItem; treeData: ITreeData }) => {
    const rootStore = useStore();
    const { uiStore, searchStore, fileStore } = rootStore;
    const { edit: onEdit, duplicate: onDuplicate, delete: onDelete, replace: onReplace } = treeData;
    const show = useContextMenu();
    const handleContextMenu = useCallback(
      (event: React.MouseEvent<HTMLDivElement, MouseEvent>) => {
        show(
          event.clientX,
          event.clientY,
          <SearchItemContextMenu
            searchItem={nodeData}
            onEdit={onEdit}
            onDelete={onDelete}
            onDuplicate={onDuplicate}
            onReplace={onReplace}
          />,
        );
      },
      [show, nodeData, onEdit, onDelete, onDuplicate, onReplace],
    );

    const handleClick = useCallback(
      (e: React.MouseEvent) => {
        // A normal saved search belongs to the managed library, not the
        // temporary Explorer result set.
        uiStore.setExplorerCurrentDirectory('');
        fileStore.exitExplorerMode();
        runInAction(() => {
          if (!e.ctrlKey) {
            uiStore.replaceSearchCriterias(nodeData.rootGroup);
          } else {
            uiStore.toggleSearchCriterias(nodeData.rootGroup);
          }
        });
      },
      [fileStore, nodeData.rootGroup, uiStore],
    );

    const handleEdit = useCallback(
      (e: React.MouseEvent<HTMLButtonElement>) => {
        e.preventDefault();
        e.stopPropagation();
        treeData.edit(nodeData);
      },
      [nodeData, treeData],
    );

    const dndData = useSearchDnD();
    const handleDragStart = useCallback(
      (event: React.DragEvent<HTMLDivElement>) =>
        runInAction(() =>
          DnDHelper.onDragStart(event, nodeData.name, uiStore.theme, dndData, nodeData),
        ),
      [dndData, nodeData, uiStore],
    );

    const handleDragOver = useCallback(
      (event: React.DragEvent<HTMLDivElement>) => DnDHelper.onDragOver(event, dndData, false),
      [dndData],
    );

    const handleDragLeave = useCallback(
      (event: React.DragEvent<HTMLDivElement>) => DnDHelper.onDragLeave(event),
      [],
    );

    const handleDrop = useCallback(
      (event: React.DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        event.stopPropagation();
        runInAction(() => {
          if (!dndData.source) {
            return;
          }
          const relativeMovePos = DnDHelper.onDrop(event);

          if (relativeMovePos === 'middle') {
            // not possible for searches, no middle position allowed
          } else {
            let target = nodeData;
            if (relativeMovePos === -1) {
              const index = searchStore.searchList.indexOf(target) - 1;
              if (index >= 0) {
                target = searchStore.searchList[index];
              }
            }
            searchStore.reorder(dndData.source, target);
          }
        });
      },
      [dndData.source, nodeData, searchStore],
    );

    return (
      <div
        className="tree-content-label"
        onClick={handleClick}
        draggable
        onContextMenu={handleContextMenu}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onDragEnd={(event) => {
          delete event.currentTarget.dataset.dndSource;
          dndData.source = undefined;
        }}
      >
        {/* {IconSet.SEARCH} */}
        {nodeData.rootGroup.conjunction === 'or' ? IconSet.SEARCH_ANY : IconSet.SEARCH_ALL}
        <div className="label-text">{nodeData.name}</div>

        <button className="btn btn-icon" onClick={handleEdit}>
          {IconSet.EDIT}
        </button>
      </div>
    );
  },
);

interface SearchItemCriteriaProps {
  nodeData: ClientFileSearchCriteria | ClientSearchGroup;
  treeData: ITreeData;
}

const SearchItemNode = observer(({ nodeData }: SearchItemCriteriaProps) => {
  const rootStore = useStore();
  const { uiStore } = rootStore;

  // TODO: context menu for individual criteria of search items?

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      runInAction(() => {
        let ndata: ClientSearchGroup | ClientFileSearchCriteria[] = [];
        if (isClientSearchGroup(nodeData)) {
          ndata = nodeData;
        } else {
          ndata = [nodeData];
        }
        if (!e.ctrlKey) {
          uiStore.replaceSearchCriterias(ndata);
        } else {
          uiStore.toggleSearchCriterias(ndata);
        }
      });
    },
    [nodeData, uiStore],
  );

  const label = isClientSearchGroup(nodeData)
    ? nodeData.name
      ? nodeData.name
      : nodeData
          .getLabels(CustomKeyDict, rootStore)
          .map((l) => l.label)
          .join(', ')
    : nodeData.getLabel(CustomKeyDict, rootStore);

  return (
    <div
      className="tree-content-label"
      onClick={handleClick}
      // onContextMenu={handleContextMenu}
    >
      {isClientSearchGroup(nodeData)
        ? nodeData.conjunction === 'or'
          ? IconSet.SEARCH_ANY
          : IconSet.SEARCH_ALL
        : nodeData.valueType === 'array'
        ? IconSet.TAG
        : nodeData.valueType === 'string'
        ? IconSet.FILTER_NAME_DOWN
        : nodeData.valueType === 'number'
        ? IconSet.FILTER_FILTER_DOWN
        : IconSet.FILTER_DATE}
      <div className="label-text" data-tooltip={label}>
        {label}
      </div>
    </div>
  );
});

interface ISearchTreeProps {
  onEdit: (search: ClientFileSearchItem) => void;
  onDelete: (search: ClientFileSearchItem) => void;
  onDuplicate: (search: ClientFileSearchItem) => void;
  onReplace: (search: ClientFileSearchItem) => void;
}

const SavedSearchesList = ({ onDelete, onEdit, onDuplicate, onReplace }: ISearchTreeProps) => {
  const rootStore = useStore();
  const { searchStore, uiStore } = rootStore;
  const [expansion, setExpansion] = useState<IExpansionState>({});
  const treeData: ITreeData = useMemo<ITreeData>(
    () => ({
      expansion,
      setExpansion,
      delete: onDelete,
      edit: onEdit,
      duplicate: onDuplicate,
      replace: onReplace,
    }),
    [expansion, onDelete, onDuplicate, onEdit, onReplace],
  );
  const [branches, setBranches] = useState<ITreeItem[]>([]);

  const handleBranchKeyDown = useCallback(
    (
      event: React.KeyboardEvent<HTMLLIElement>,
      nodeData: ClientFileSearchItem | ClientFileSearchCriteria,
      treeData: ITreeData,
    ) =>
      createBranchOnKeyDown(
        event,
        nodeData,
        treeData,
        isExpanded,
        () => {},
        toggleExpansion,
        customKeys.bind(
          null,
          (crits: ClientFileSearchCriteria[] | ClientSearchGroup, searchMatchAny: boolean) => {
            uiStore.replaceSearchCriterias(crits);
            if (uiStore.searchMatchAny !== searchMatchAny) {
              uiStore.toggleSearchMatchAny();
            }
          },
        ),
      ),
    [uiStore],
  );

  useAutorun(() => {
    setBranches(searchStore.searchList.map(mapItem));
  });

  return (
    <Tree
      id="saved-searches-list"
      multiSelect
      children={branches}
      treeData={treeData}
      toggleExpansion={toggleExpansion}
      onBranchKeyDown={handleBranchKeyDown}
    />
  );
};

interface IFolderBookmarkDialogProps {
  bookmark: ExplorerBookmark;
  onClose: () => void;
}

const FolderBookmarkDialog = observer(({ bookmark, onClose }: IFolderBookmarkDialogProps) => {
  const [name, setName] = useState(bookmark.name);
  const [path, setPath] = useState(bookmark.path);
  const [includeSubfolders, setIncludeSubfolders] = useState(bookmark.includeSubfolders);

  const save = () => {
    if (!path.trim()) return;
    saveExplorerBookmarks(
      getExplorerBookmarks().map((item) =>
        item.id === bookmark.id
          ? { ...item, name: name.trim() || path.split(/[\\\\/]/).pop() || item.name, path: path.trim(), includeSubfolders }
          : item,
      ),
    );
    onClose();
  };

  return (
    <Dialog open title={`Folder: "${bookmark.name}"`} icon={IconSet.FOLDER_CLOSE} onCancel={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <label htmlFor="folder-bookmark-name">Name</label>
        <input id="folder-bookmark-name" className="input" value={name} onChange={(event) => setName(event.target.value)} />
        <label htmlFor="folder-bookmark-path">Folder path</label>
        <input id="folder-bookmark-path" className="input" value={path} onChange={(event) => setPath(event.target.value)} />
        <label className="checkbox">
          <input type="checkbox" checked={includeSubfolders} onChange={(event) => setIncludeSubfolders(event.target.checked)} />
          Include subfolders
        </label>
        <fieldset className="dialog-actions">
          <Button styling="outlined" text="Cancel" icon={IconSet.CLOSE} onClick={onClose} />
          <Button styling="filled" text="Save" icon={IconSet.SELECT_CHECKED} onClick={save} disabled={!path.trim()} />
        </fieldset>
      </form>
    </Dialog>
  );
});

interface IFolderBookmarksProps {
  onEdit: (bookmark: ExplorerBookmark) => void;
  onDelete: (bookmark: ExplorerBookmark) => void;
}

const FolderBookmarks = observer(({ onEdit, onDelete }: IFolderBookmarksProps) => {
  const { uiStore } = useStore();
  const [bookmarks, setBookmarks] = useState<ExplorerBookmark[]>(() => getExplorerBookmarks());
  const show = useContextMenu();
  const draggedBookmark = useRef<string | null>(null);

  useEffect(() => {
    const refresh = () => setBookmarks(getExplorerBookmarks());
    window.addEventListener(EXPLORER_BOOKMARKS_CHANGED, refresh);
    return () => window.removeEventListener(EXPLORER_BOOKMARKS_CHANGED, refresh);
  }, []);

  const openBookmark = (bookmark: ExplorerBookmark) => {
    uiStore.removeSearchCriteriaByKey('absolutePath');
    uiStore.setExplorerIncludeSubfolders(bookmark.includeSubfolders);
    uiStore.setExplorerCurrentDirectory(bookmark.path);
    window.dispatchEvent(
      new CustomEvent(EXPLORER_REVEAL_FOLDER, {
        detail: { includeSubfolders: bookmark.includeSubfolders },
      }),
    );
    const expansion = uiStore.outlinerExpansion.slice();
    expansion[1] = true;
    uiStore.setOutlinerExpansion(expansion);
    if (!uiStore.isOutlinerOpen) uiStore.toggleOutliner();
  };

  if (bookmarks.length === 0) return null;
  return (
    <div className="saved-folder-bookmarks" role="tree" style={{ '--level': 0 } as React.CSSProperties}>
      {bookmarks.map((bookmark) => (
        <div className="saved-folder-bookmark-item" role="treeitem" aria-level={1} key={bookmark.id}
          draggable
          onDragStart={(event) => { draggedBookmark.current = bookmark.id; event.dataTransfer.setData('application/x-allusion-folder-bookmark', bookmark.id); event.dataTransfer.effectAllowed = 'move'; }}
          onDragOver={(event) => { if (event.dataTransfer.types.includes('application/x-allusion-folder-bookmark')) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } }}
          onDrop={(event) => {
            const sourceId = event.dataTransfer.getData('application/x-allusion-folder-bookmark');
            if (!sourceId || sourceId === bookmark.id) return;
            event.preventDefault(); event.stopPropagation();
            const ordered = getExplorerBookmarks();
            const from = ordered.findIndex((item) => item.id === sourceId);
            const to = ordered.findIndex((item) => item.id === bookmark.id);
            if (from < 0 || to < 0) return;
            const [moved] = ordered.splice(from, 1);
            ordered.splice(to, 0, moved);
            saveExplorerBookmarks(ordered);
            setBookmarks(ordered);
            draggedBookmark.current = null;
          }}
          onDragEnd={() => { draggedBookmark.current = null; }}>
          <div className="label">
            <div className="default_caret" aria-hidden="true" style={{ visibility: 'hidden' }} />
            <div
              className="tree-content-label"
              title={bookmark.path}
              onClick={() => openBookmark(bookmark)}
              onContextMenu={(event) => {
                event.preventDefault();
                show(
                  event.clientX,
                  event.clientY,
                  <Menu>
                    <MenuItem text="Open folder" onClick={() => openBookmark(bookmark)} icon={IconSet.FOLDER_CLOSE} />
                    <MenuItem text="Edit" onClick={() => onEdit(bookmark)} icon={IconSet.EDIT} />
                    <MenuItem text="Delete" onClick={() => onDelete(bookmark)} icon={IconSet.DELETE} />
                  </Menu>,
                );
              }}
            >
              {IconSet.FOLDER_CLOSE}
              <div className="label-text">{bookmark.name}</div>
              <button
                className="btn btn-icon"
                title="Edit"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onEdit(bookmark);
                }}
              >
                {IconSet.EDIT}
              </button>
              <button
                className="btn btn-icon"
                title="Delete"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onDelete(bookmark);
                }}
              >
                {IconSet.DELETE}
              </button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
});

const SavedSearchesPanel = observer((props: Partial<MultiSplitPaneProps>) => {
  const rootStore = useStore();
  const { searchStore, uiStore } = rootStore;

  const isEmpty = searchStore.searchList.length === 0;

  const [editableSearch, setEditableSearch] = useState<ClientFileSearchItem>();
  const [deletableSearch, setDeletableSearch] = useState<ClientFileSearchItem>();
  const [editableBookmark, setEditableBookmark] = useState<ExplorerBookmark>();
  const [deletableBookmark, setDeletableBookmark] = useState<ExplorerBookmark>();

  const saveCurrentSearch = async () => {
    const savedSearch = await searchStore.create(
      runInAction(() => {
        return new ClientFileSearchItem(
          generateId(),
          uiStore.searchRootGroup
            .getLabels(CustomKeyDict, rootStore)
            .map((label) => label.label)
            .join(', ') || 'New search',
          uiStore.searchRootGroup.serialize(rootStore, true),
          searchStore.searchList.length,
        );
      }),
    );
    setEditableSearch(savedSearch);
  };

  const data = useRef(observable({ source: undefined }));

  return (
    <SearchDnDProvider value={data.current}>
      <MultiSplitPane
        id="saved-searches"
        title="Saved Searches"
        headerToolbar={
          <Toolbar controls="saved-searches-list" isCompact>
            <ToolbarButton
              icon={IconSet.PLUS}
              text="Save current search"
              onClick={saveCurrentSearch}
              tooltip={Tooltip.Create}
            />
          </Toolbar>
        }
        {...props}
      >
        <FolderBookmarks onEdit={setEditableBookmark} onDelete={setDeletableBookmark} />
        <SavedSearchesList
          onEdit={setEditableSearch}
          onDelete={setDeletableSearch}
          onDuplicate={searchStore.duplicate}
          onReplace={searchStore.replaceWithActiveSearch}
        />
        {isEmpty && (
          <Callout icon={IconSet.INFO}>Click + to save your current search criteria.</Callout>
        )}

        {editableSearch && (
          <SearchItemDialog
            searchItem={editableSearch}
            onClose={() => setEditableSearch(undefined)}
          />
        )}
        {deletableSearch && (
          <SavedSearchRemoval
            object={deletableSearch}
            onClose={() => setDeletableSearch(undefined)}
          />
        )}
        {editableBookmark && (
          <FolderBookmarkDialog
            bookmark={editableBookmark}
            onClose={() => setEditableBookmark(undefined)}
          />
        )}
        {deletableBookmark && (
          <FolderBookmarkRemoval
            object={deletableBookmark}
            onClose={() => setDeletableBookmark(undefined)}
            onConfirmRemoval={() =>
              saveExplorerBookmarks(getExplorerBookmarks().filter((item) => item.id !== deletableBookmark.id))
            }
          />
        )}
      </MultiSplitPane>
    </SearchDnDProvider>
  );
});

export default SavedSearchesPanel;
