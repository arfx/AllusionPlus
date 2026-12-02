import { observer } from 'mobx-react-lite';
import React from 'react';
import { useStore } from '../../contexts/StoreContext';
import LocationsPanel from './LocationsPanel';
import ExplorerPanel from './ExplorerPanel';
import SavedSearchesPanel from './SavedSearchesPanel';
import TagsPanel, { OutlinerActionBar } from './TagsPanel';
import FileEditorsPanel from './FileEditorsPanel';
import DockableSidebar from './DockableSidebar';
import MultiSplit from 'widgets/MultiSplit';

const Outliner = () => {
  const { uiStore, fileStore } = useStore();
  return (
    <nav id="outliner" className={!uiStore.areOutlinerActionBarLibraryButtonsVisible && fileStore.numMissingFiles === 0 ? 'actionbar-hidden' : ''} aria-expanded={uiStore.isOutlinerOpen}>
      <div id="outliner-content" className={[uiStore.showTreeConnectorLines ? 'show-hierarchy-connector' : '', uiStore.areSidebarActionIconsAlwaysVisible ? 'sidebar-action-icons-always-visible' : ''].filter(Boolean).join(' ')}>
        {uiStore.isDockableSidebarEnabled ? (
          <DockableSidebar activatePanel={(uiStore.isFileTagsEditorOpen || uiStore.isFileExtraPropertiesEditorOpen || uiStore.isFileExifEditorOpen) ? 'file-editors' : null} panels={{
            locations: <LocationsPanel />,
            explorer: <ExplorerPanel />,
            'saved-searches': <SavedSearchesPanel />,
            tags: <TagsPanel className="dockable-tags-panel" />,
            'file-editors': <FileEditorsPanel dockable />, 
          }} />
        ) : (
          <MultiSplit
            onUpdateExpansion={uiStore.setOutlinerExpansion}
            expansion={Array.from(uiStore.outlinerExpansion)}
            heights={Array.from(uiStore.outlinerHeights)}
            setHeights={uiStore.setOutlinerHeights}
          >
            <LocationsPanel />
            <ExplorerPanel />
            <TagsPanel />
            <FileEditorsPanel />
            <SavedSearchesPanel />
          </MultiSplit>
        )}
        {!uiStore.isDockableSidebarEnabled && <FileEditorsPanel />}
      </div>
      <OutlinerActionBar />
    </nav>
  );
};
export default observer(Outliner);
