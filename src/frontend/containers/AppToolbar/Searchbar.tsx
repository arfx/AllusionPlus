import { observer } from 'mobx-react-lite';
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { useStore } from '../../contexts/StoreContext';
import { RendererMessenger } from '../../../ipc/renderer';
import { EXPLORER_REVEAL_FOLDER } from '../../entities/ExplorerBookmark';
import { EXPLORER_COMPUTER_ROOT } from '../../../ipc/messages';
import { ClientSearchGroup } from 'src/frontend/entities/SearchItem';
import { generateId } from 'src/api/id';
const SEARCHBAR_ID = 'toolbar-searchbar';

const Searchbar = observer(() => {
  const { uiStore } = useStore();
  const searchCriteriaList = uiStore.searchRootGroup.children;

  // Only show quick search bar when all criteria are tags,
  // otherwise show a search bar that opens to the advanced search form
  // Exception: Searching for untagged files (tag contains empty value)
  // -> show as custom label in CriteriaList
  const isQuickSearch =
    searchCriteriaList.length === 0 ||
    searchCriteriaList.every(
      (crit) =>
        crit instanceof ClientTagSearchCriteria &&
        crit.key === 'tags' &&
        crit.operator === 'containsRecursively' &&
        (crit as ClientTagSearchCriteria).value,
    );

  return (
    <div id={SEARCHBAR_ID} className="searchbar">
      {isQuickSearch ? <QuickSearchList /> : <CriteriaList />}
    </div>
  );
});

export default Searchbar;

import {
  ClientExtraPropertySearchCriteria,
  ClientFileSearchCriteria,
  ClientNumberSearchCriteria,
  ClientStringSearchCriteria,
  ClientTagSearchCriteria,
  CustomKeyDict,
} from 'src/frontend/entities/SearchCriteria';
import { ClientTag } from 'src/frontend/entities/Tag';
import { normalizeBase } from 'common/core';

import { IconButton, IconSet, Row, Tag } from 'widgets';

import { TagSelector } from 'src/frontend/components/TagSelector';
import { useAction, useComputed } from 'src/frontend/hooks/mobx';
import { ExtraPropertySelector } from 'src/frontend/components/ExtraPropertySelector';
import { ClientExtraProperty } from 'src/frontend/entities/ExtraProperty';
import { ExtraPropertyType, getExtraPropertyDefaultValue } from 'src/api/extraProperty';
import { OperatorType } from 'src/api/search-criteria';
import { usePopover } from 'widgets/popovers/usePopover';
import { RowProps } from 'widgets/combobox/Grid';
import ReactDOM from 'react-dom';

const QuickSearchList = observer(() => {
  const rootStore = useStore();
  const { uiStore, tagStore, locationStore, extraPropertyStore } = rootStore;

  const selection = useComputed(() => {
    const selectedItems: ClientTag[] = [];
    uiStore.searchCriteriaList.forEach((c) => {
      if (c instanceof ClientTagSearchCriteria && c.value) {
        const item = tagStore.get(c.value);
        if (item) {
          selectedItems.push(item);
        }
      }
    });
    return selectedItems;
  });

  const handleSelect = useAction((item: Readonly<ClientTag>) =>
    uiStore.addSearchCriteria(
      new ClientTagSearchCriteria(undefined, 'tags', item.id, 'containsRecursively'),
    ),
  );

  const handleDeselect = useAction((item: Readonly<ClientTag>) => {
    const crit = uiStore.searchCriteriaList.find(
      (c) => c instanceof ClientTagSearchCriteria && c.value === item.id,
    );
    if (crit) {
      uiStore.removeSearchCriteria(crit);
    }
  });

  const navigateToExplorerPath = useCallback(async (path: string, resetTextBox?: () => void) => {
    try {
      await RendererMessenger.explorerReadDirectory(path, locationStore.enabledExtensions);
      resetTextBox?.();
      uiStore.removeSearchCriteriaByKey('absolutePath');
      uiStore.setExplorerCurrentDirectory(path);
      const expansion = uiStore.outlinerExpansion.slice();
      expansion[1] = true;
      uiStore.setOutlinerExpansion(expansion);
      if (!uiStore.isOutlinerOpen) uiStore.toggleOutliner();
      window.dispatchEvent(new CustomEvent(EXPLORER_REVEAL_FOLDER, {
        detail: { includeSubfolders: uiStore.explorerIncludeSubfolders },
      }));
    } catch (error) {
      console.warn('Could not open path in Explorer', path, error);
    }
  }, [locationStore, uiStore]);

  const handlePathPaste = useCallback((event: React.ClipboardEvent<HTMLInputElement>) => {
    const pastedPath = event.clipboardData.getData('text').trim().replace(/^"|"$/g, '');
    const isAbsolutePath = /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(pastedPath);
    if (!isAbsolutePath) return;
    event.preventDefault();
    void navigateToExplorerPath(pastedPath);
  }, [navigateToExplorerPath]);

  const submitQuickSearch = useCallback((rawQuery: string) => {
    const query = rawQuery.trim();
    if (!query) return;

    const pathOnly = /^path:(.*)$/i.exec(query);
    const searchTerm = pathOnly ? pathOnly[1].trim() : query;
    if (!searchTerm) return;

    // Replace the previous free-text search while preserving any manually
    // selected tags and advanced criteria.
    for (const child of [...uiStore.searchRootGroup.children]) {
      if (child instanceof ClientSearchGroup && child.name.startsWith('Quick search: ')) {
        uiStore.searchRootGroup.children.remove(child);
        child.dispose();
      }
    }

    const criteria: ClientFileSearchCriteria[] = pathOnly
      ? [
          new ClientStringSearchCriteria(undefined, 'absolutePath', searchTerm, 'contains'),
          new ClientStringSearchCriteria(undefined, 'relativePath', searchTerm, 'contains'),
        ]
      : [
          new ClientStringSearchCriteria(undefined, 'name', searchTerm, 'contains'),
          new ClientStringSearchCriteria(undefined, 'absolutePath', searchTerm, 'contains'),
          new ClientStringSearchCriteria(undefined, 'relativePath', searchTerm, 'contains'),
        ];

    if (!pathOnly) {
      criteria.push(new ClientStringSearchCriteria(undefined, 'extension', searchTerm, 'contains'));

      const normalizedQuery = searchTerm.toLocaleLowerCase();
      for (const tag of tagStore.tagList) {
        if (tag.isMatch(normalizeBase(searchTerm)) > 0) {
          criteria.push(new ClientTagSearchCriteria(undefined, 'tags', tag.id));
        }
      }

      for (const property of extraPropertyStore.extraPropertiesList) {
        if (property.name.toLocaleLowerCase().includes(normalizedQuery)) {
          criteria.push(new ClientExtraPropertySearchCriteria(
            undefined, 'extraProperties', [property.id, 0], 'existsInFile',
          ));
        } else if (property.type === ExtraPropertyType.text) {
          criteria.push(new ClientExtraPropertySearchCriteria(
            undefined, 'extraProperties', [property.id, searchTerm], 'contains',
          ));
        } else if (/^[-+]?\d+(?:\.\d+)?$/.test(searchTerm)) {
          criteria.push(new ClientExtraPropertySearchCriteria(
            undefined, 'extraProperties', [property.id, Number(searchTerm)], 'equals',
          ));
        }
      }

      if (/^\d+(?:\.\d+)?$/.test(searchTerm)) {
        const numericValue = Number(searchTerm);
        criteria.push(
          new ClientNumberSearchCriteria(undefined, 'width', numericValue, 'equals'),
          new ClientNumberSearchCriteria(undefined, 'height', numericValue, 'equals'),
          new ClientNumberSearchCriteria(undefined, 'size', numericValue, 'equals'),
        );
      }
    }

    const searchGroup = new ClientSearchGroup(
      generateId(),
      `Quick search: ${searchTerm}`,
      'or',
      criteria.map((criterion) => criterion.serialize(rootStore)),
    );
    uiStore.addSearchCriterias(searchGroup);
  }, [extraPropertyStore, rootStore, tagStore, uiStore]);

  const renderCreateOption = useRef((query: string, resetTextBox: () => void) => {
    const trimmedQuery = query.trim();
    const pathSearchMatch = /^path:(.*)$/i.exec(trimmedQuery);
    const pathSearchQuery = pathSearchMatch?.[1]?.trim() ?? '';
    const isPathSearch = !!pathSearchMatch;
    const isAbsolutePath = !isPathSearch && /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(trimmedQuery);
    const openExplorerPath = () => navigateToExplorerPath(trimmedQuery, resetTextBox);
    const searchValue = isPathSearch ? pathSearchQuery : query;
    return [
      ...(isAbsolutePath ? [
        <Row id="open-folder-in-explorer-option" index={0} key="open-folder-in-explorer" value={`Open folder in Explorer: "${trimmedQuery}"`} onClick={() => void openExplorerPath()} icon={IconSet.FOLDER_CLOSE} />,
      ] : []),
      ...(isPathSearch ? [
        <Row
          id="search-in-path-option"
          index={0}
          key="search-in-path"
          value={`Search in file paths for "${searchValue}"`}
          onClick={() => {
            resetTextBox();
            if (!searchValue) return;
            const selectedFolder = uiStore.explorerCurrentDirectory;
            const useFolderScope = uiStore.explorerSearchInSelectedFolder && selectedFolder && selectedFolder !== EXPLORER_COMPUTER_ROOT;
            if (useFolderScope) {
              const folderPrefix = /[\\/]$/.test(selectedFolder) ? selectedFolder : selectedFolder + (selectedFolder.includes('\\') ? '\\' : '/');
              const folderScope = new ClientStringSearchCriteria(undefined, 'absolutePath', folderPrefix, 'startsWithIgnoreCase');
              const pathQuery = new ClientStringSearchCriteria(undefined, 'absolutePath', searchValue);
              uiStore.addSearchCriterias(new ClientSearchGroup(generateId(), 'Folder search', 'and', [
                folderScope.serialize(undefined),
                pathQuery.serialize(undefined),
              ]));
            } else {
              uiStore.addSearchCriteria(new ClientStringSearchCriteria(undefined, 'absolutePath', searchValue));
            }
          }}
        />,
      ] : []),
      ...(!isPathSearch ? [
        <QuickExtraPropertySearchOption
          key="search-in-extra-property"
          id="search-in-extra-property-option"
          index={isAbsolutePath ? 1 : 0}
          value={`Search for "${query}" in an extra property`}
          query={query}
          resetTextBox={resetTextBox}
        />,
        <Row
          id="search-in-path-option"
          index={isAbsolutePath ? 2 : 1}
          key="search-in-path"
          value={`Search in file paths for "${query}"`}
          onClick={() => {
            resetTextBox();
            if (!query) return;
            const selectedFolder = uiStore.explorerCurrentDirectory;
            const useFolderScope = uiStore.explorerSearchInSelectedFolder && selectedFolder && selectedFolder !== EXPLORER_COMPUTER_ROOT;
            if (useFolderScope) {
              const folderPrefix = /[\\/]$/.test(selectedFolder) ? selectedFolder : selectedFolder + (selectedFolder.includes('\\') ? '\\' : '/');
              const folderScope = new ClientStringSearchCriteria(undefined, 'absolutePath', folderPrefix, 'startsWithIgnoreCase');
              const pathQuery = new ClientStringSearchCriteria(undefined, 'absolutePath', query);
              uiStore.addSearchCriterias(new ClientSearchGroup(generateId(), 'Folder search', 'and', [
                folderScope.serialize(undefined),
                pathQuery.serialize(undefined),
              ]));
            } else {
              uiStore.addSearchCriteria(new ClientStringSearchCriteria(undefined, 'absolutePath', query));
            }
          }}
        />,
      ] : []),
      <Row
        id="advanced-search-option"
        index={isAbsolutePath ? 3 : isPathSearch ? 1 : 2}
        key="advanced-search"
        value="Advanced search"
        onClick={uiStore.toggleAdvancedSearch}
        icon={IconSet.SEARCH_EXTENDED}
      />,
    ];
  }).current;

  const ingnoreOnBlur = useRef((e: React.FocusEvent): boolean => {
    const searchbar = document.getElementById(SEARCHBAR_ID);
    if (searchbar) {
      return searchbar.contains(e.relatedTarget as Node);
    }
    return false;
  }).current;

  return (
    <TagSelector
      selection={selection.get()}
      onSelect={handleSelect}
      onDeselect={handleDeselect}
      onTagClick={uiStore.toggleAdvancedSearch}
      onClear={uiStore.clearSearchCriteriaTree}
      ignoreOnBlur={ingnoreOnBlur}
      renderCreateOption={renderCreateOption}
      suggestionsEnabled={uiStore.isSearchbarSuggestionsEnabled}
      onSubmitQuery={submitQuickSearch}
      onPaste={handlePathPaste}
      extraIconButtons={<SearchMatchButton disabled={selection.get().length < 2} />}
    />
  );
});

type QuickEPOption = RowProps & {
  query: string;
  resetTextBox: () => void;
  index: number;
};

const QuickExtraPropertySearchOption = (props: QuickEPOption) => {
  const { id, value, index, style, query, resetTextBox } = props;
  const { uiStore } = useStore();
  const [showExtraSelector, setShowExtraSelector] = useState(false);
  const {
    style: popoverStyle,
    reference,
    floating,
    update,
  } = usePopover('bottom-start', ['right', 'left', 'bottom', 'top'], 'fixed');

  useLayoutEffect(() => {
    if (showExtraSelector) {
      update();
    }
  }, [showExtraSelector, update]);

  const handleBlur = useRef((e: React.FocusEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setShowExtraSelector(false);
    }
  }).current;

  const handleExtraPropertySelect = useCallback(
    (eventExtraProperty: ClientExtraProperty) => {
      resetTextBox();
      // Convert query to a valid value and set operator
      let value: any;
      let operator: OperatorType;
      switch (eventExtraProperty.type) {
        case ExtraPropertyType.text:
          value = query;
          operator = 'contains';
          break;
        case ExtraPropertyType.number:
          const match = query.match(/[-+]?\d*\.?\d+(e[-+]?\d+)?/i);
          value = match
            ? parseFloat(match[0])
            : getExtraPropertyDefaultValue(ExtraPropertyType.number);
          operator = 'equals';
          break;
        default:
          const _exhaustiveCheck: never = eventExtraProperty.type;
          return _exhaustiveCheck;
      }

      uiStore.addSearchCriteria(
        new ClientExtraPropertySearchCriteria(
          undefined,
          'extraProperties',
          [eventExtraProperty.id, value],
          operator,
        ),
      );
    },
    [query, resetTextBox, uiStore],
  );

  const portalRoot = document.getElementById(SEARCHBAR_ID);

  return (
    <>
      <Row
        style={style}
        id={id}
        index={index}
        value={value}
        onClick={() => {
          setShowExtraSelector(true);
        }}
      />
      {portalRoot &&
        // Need to use portals since popovers don't work inside containers that have the transform property, which is used in virtualized grid.
        ReactDOM.createPortal(
          <div ref={reference}>
            {showExtraSelector && (
              <div
                ref={floating}
                tabIndex={-1}
                onBlur={handleBlur}
                data-popover
                data-open={showExtraSelector}
                style={popoverStyle}
              >
                <ExtraPropertySelector onSelect={handleExtraPropertySelect} />
              </div>
            )}
          </div>,
          portalRoot,
        )}
    </>
  );
};

const SearchMatchButton = observer(({ disabled }: { disabled: boolean }) => {
  const { fileStore, uiStore } = useStore();

  const handleClick = useRef((e: React.MouseEvent) => {
    e.stopPropagation();
    uiStore.toggleSearchMatchAny();
    fileStore.refetch();
  }).current;

  return (
    <IconButton
      icon={uiStore.searchMatchAny ? IconSet.SEARCH_ANY : IconSet.SEARCH_ALL}
      text={`Search using ${uiStore.searchMatchAny ? 'any' : 'all'} queries`}
      onClick={handleClick}
      className="btn-icon-large"
      disabled={disabled}
    />
  );
});

const CriteriaList = observer(() => {
  const rootStore = useStore();
  const { fileStore, uiStore } = rootStore;
  return (
    <div className="input" onClick={uiStore.toggleAdvancedSearch}>
      <div className="multiautocomplete-input">
        <div className="input-wrapper">
          {uiStore.searchRootGroup.getLabels(CustomKeyDict, rootStore).map((label) => (
            <Tag
              key={`${label.id}`}
              text={label.label}
              onRemove={() => uiStore.removeSearchCriteriaById(label.id)}
              // Italicize system tags (for now only "Untagged images")
              className={label.isSystemTag ? 'italic' : undefined}
            />
          ))}
        </div>

        <IconButton
          icon={uiStore.searchMatchAny ? IconSet.SEARCH_ANY : IconSet.SEARCH_ALL}
          text={`Search using ${uiStore.searchMatchAny ? 'any' : 'all'} queries`}
          onClick={(e) => {
            uiStore.toggleSearchMatchAny();
            fileStore.refetch();
            e.stopPropagation();
            e.preventDefault();
            // TODO: search input element keeps focus after click???
          }}
          className="btn-icon-large"
        />

        <IconButton
          icon={IconSet.CLOSE}
          text="Clear"
          onClick={(e) => {
            uiStore.clearSearchCriteriaTree();
            e.stopPropagation();
            e.preventDefault();
          }}
        />
      </div>
    </div>
  );
});
