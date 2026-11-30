import { observer } from 'mobx-react-lite';
import React from 'react';
import { useStore } from '../../contexts/StoreContext';
import LocationsPanel from './LocationsPanel';
import ExplorerPanel from './ExplorerPanel';
import SavedSearchesPanel from './SavedSearchesPanel';
import TagsPanel, { OutlinerActionBar } from './TagsPanel';
import FileEditorsPanel from './FileEditorsPanel';
import DockableSidebar from './DockableSidebar';

const Outliner = () => {
  const { uiStore } = useStore();
  return (
    <nav id="outliner" aria-expanded={uiStore.isOutlinerOpen}>
      <div id="outliner-content" className={uiStore.showTreeConnectorLines ? 'show-hierarchy-connector' : ''}>
        <DockableSidebar panels={{
          locations: <LocationsPanel />,
          explorer: <ExplorerPanel />,
          'saved-searches': <SavedSearchesPanel />,
          tags: <TagsPanel />,
        }} />
        <FileEditorsPanel />
      </div>
      <OutlinerActionBar />
    </nav>
  );
};
export default observer(Outliner);
