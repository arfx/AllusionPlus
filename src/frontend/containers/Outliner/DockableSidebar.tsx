import React, { ReactNode, useEffect, useRef, useState } from 'react';

export type SidebarPanelId = 'locations' | 'explorer' | 'saved-searches' | 'tags';
type PanelGroup = { id: string; title: string; panels: SidebarPanelId[]; activePanel: SidebarPanelId };
type SidebarLayout = { groups: PanelGroup[] };

const STORAGE_KEY = 'allusion-dockable-sidebar-layout-v1';
const PANEL_TITLES: Record<SidebarPanelId, string> = {
  locations: 'Locations', explorer: 'Explorer', 'saved-searches': 'Saved Searches', tags: 'Tags',
};
const PANEL_IDS: SidebarPanelId[] = ['locations', 'explorer', 'saved-searches', 'tags'];
const DEFAULT_LAYOUT: SidebarLayout = { groups: [
  { id: 'browse', title: 'Browse', panels: ['locations', 'explorer', 'saved-searches'], activePanel: 'locations' },
  { id: 'organize', title: 'Organize', panels: ['tags'], activePanel: 'tags' },
] };
const PANEL_DRAG_TYPE = 'application/x-allusion-sidebar-panel';
const GROUP_DRAG_TYPE = 'application/x-allusion-sidebar-group';

const normalizeLayout = (candidate: unknown): SidebarLayout => {
  if (!candidate || typeof candidate !== 'object' || !Array.isArray((candidate as SidebarLayout).groups)) return DEFAULT_LAYOUT;
  const seen = new Set<SidebarPanelId>();
  const groups = (candidate as SidebarLayout).groups
    .filter((group) => group && typeof group.id === 'string' && Array.isArray(group.panels))
    .map((group, index) => {
      const panels = group.panels.filter((id): id is SidebarPanelId => {
        if (!PANEL_IDS.includes(id) || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      const activePanel = panels.includes(group.activePanel) ? group.activePanel : panels[0];
      return { id: group.id, title: typeof group.title === 'string' ? group.title : `Group ${index + 1}`, panels, activePanel };
    }).filter((group) => group.panels.length > 0);
  const missing = PANEL_IDS.filter((id) => !seen.has(id));
  if (!groups.length) return DEFAULT_LAYOUT;
  if (missing.length) groups[0].panels.push(...missing);
  groups.forEach((group) => { if (!group.panels.includes(group.activePanel)) group.activePanel = group.panels[0]; });
  return { groups };
};

const DockableSidebar = ({ panels }: { panels: Record<SidebarPanelId, ReactNode> }) => {
  const sidebarRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<SidebarLayout>(() => {
    try { const stored = localStorage.getItem(STORAGE_KEY); return stored ? normalizeLayout(JSON.parse(stored)) : DEFAULT_LAYOUT; }
    catch { return DEFAULT_LAYOUT; }
  });

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(layout)); }
    catch (error) { console.warn('Could not persist sidebar panel layout', error); }
  }, [layout]);

  const selectPanel = (groupId: string, panelId: SidebarPanelId) => setLayout((current) => ({
    groups: current.groups.map((group) => group.id === groupId ? { ...group, activePanel: panelId } : group),
  }));

  const movePanel = (panelId: SidebarPanelId, targetGroupId: string, targetIndex: number) => setLayout((current) => {
    const groups = current.groups.map((group) => ({ ...group, panels: [...group.panels] }));
    const source = groups.find((group) => group.panels.includes(panelId));
    const target = groups.find((group) => group.id === targetGroupId);
    if (!source || !target) return current;
    const sourceIndex = source.panels.indexOf(panelId);
    source.panels.splice(sourceIndex, 1);
    if (source.activePanel === panelId) source.activePanel = source.panels[Math.min(sourceIndex, source.panels.length - 1)] ?? panelId;
    target.panels.splice(Math.max(0, Math.min(targetIndex, target.panels.length)), 0, panelId);
    target.activePanel = panelId;
    return { groups: groups.filter((group) => group.panels.length > 0) };
  });

  const createGroup = () => setLayout((current) => ({ groups: [...current.groups, { id: 'group-' + Date.now(), title: '', panels: [], activePanel: 'locations' }] }));

  const resizeGroup = (index: number, event: React.PointerEvent<HTMLDivElement>) => {
    const container = sidebarRef.current;
    if (!container || index >= layout.groups.length - 1) return;
    event.preventDefault();
    const startY = event.clientY;
    const first = layout.groups[index].height ?? 100 / layout.groups.length;
    const second = layout.groups[index + 1].height ?? 100 / layout.groups.length;
    const total = container.getBoundingClientRect().height;
    const onMove = (moveEvent: PointerEvent) => {
      const delta = ((moveEvent.clientY - startY) / total) * 100;
      const a = Math.max(15, Math.min(85, first + delta));
      const b = Math.max(15, Math.min(85, second - delta));
      setLayout((current) => ({ groups: current.groups.map((group, i) => i === index ? { ...group, height: a } : i === index + 1 ? { ...group, height: b } : group) }));
    };
    const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
    window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp);
  };

  const removeGroup = (groupId: string) => setLayout((current) => {
    if (current.groups.length <= 1) return current;
    const groups = current.groups.map((group) => ({ ...group, panels: [...group.panels] }));
    const index = groups.findIndex((group) => group.id === groupId);
    if (index < 0) return current;
    const [removed] = groups.splice(index, 1);
    const target = groups[Math.max(0, index - 1)];
    target.panels.push(...removed.panels);
    if (!target.panels.includes(target.activePanel)) target.activePanel = target.panels[0];
    return { groups };
  });

  const reorderGroup = (sourceId: string, targetId: string) => setLayout((current) => {
    if (sourceId === targetId) return current;
    const groups = [...current.groups];
    const from = groups.findIndex((group) => group.id === sourceId);
    const to = groups.findIndex((group) => group.id === targetId);
    if (from < 0 || to < 0) return current;
    const [item] = groups.splice(from, 1);
    groups.splice(to, 0, item);
    return { groups };
  });

  return (
    <div className="dockable-sidebar" ref={sidebarRef}>
      <div className="dockable-sidebar-groups">
        {layout.groups.map((group) => (
          <section className="dockable-panel-group" key={group.id} style={{ flex: group.height ? group.height + " 1 0" : "1 1 0" }}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes(PANEL_DRAG_TYPE) || event.dataTransfer.types.includes(GROUP_DRAG_TYPE)) event.preventDefault();
            }}
            onDrop={(event) => {
              const panelId = event.dataTransfer.getData(PANEL_DRAG_TYPE) as SidebarPanelId;
              const groupId = event.dataTransfer.getData(GROUP_DRAG_TYPE);
              if (panelId && PANEL_IDS.includes(panelId)) { event.preventDefault(); movePanel(panelId, group.id, group.panels.length); }
              else if (groupId) { event.preventDefault(); reorderGroup(groupId, group.id); }
            }}>
            <div className="dockable-panel-tabs">
              <span className="dockable-group-title" draggable
                onDragStart={(event) => { event.dataTransfer.setData(GROUP_DRAG_TYPE, group.id); event.dataTransfer.effectAllowed = 'move'; }}
                title="Drag to reorder group" aria-label="Reorder panel group">⠿</span>
              {group.panels.map((panelId, index) => (
                <button type="button" key={panelId}
                  className={`dockable-panel-tab ${group.activePanel === panelId ? 'active' : ''}`}
                  draggable onClick={() => selectPanel(group.id, panelId)}
                  onDragStart={(event) => { event.dataTransfer.setData(PANEL_DRAG_TYPE, panelId); event.dataTransfer.effectAllowed = 'move'; }}
                  onDragOver={(event) => { if (event.dataTransfer.types.includes(PANEL_DRAG_TYPE)) event.preventDefault(); }}
                  onDrop={(event) => {
                    const draggedPanel = event.dataTransfer.getData(PANEL_DRAG_TYPE) as SidebarPanelId;
                    if (draggedPanel && PANEL_IDS.includes(draggedPanel)) {
                      event.preventDefault(); event.stopPropagation(); movePanel(draggedPanel, group.id, index);
                    }
                  }}
                  title="Click to open; drag to move or reorder">{PANEL_TITLES[panelId]}</button>
              ))}
              <button type="button" className="dockable-panel-add" onClick={createGroup} title="Create a new panel group">+</button>
              {layout.groups.length > 1 && (
                <button type="button" className="dockable-panel-group-remove" onClick={() => removeGroup(group.id)} title="Remove group; move its panels to the previous group">×</button>
              )}
            </div>
            <div className="dockable-panel-content">
              {group.panels.map((panelId) => (
                <div key={panelId} className="dockable-panel-view"
                  style={{ display: group.activePanel === panelId ? 'flex' : 'none' }}>
                  {panels[panelId]}
                </div>
              ))}
              {!group.panels.length && <div className="dockable-panel-empty">Drop a panel tab here</div>}
            </div>
          </section>
          {index < layout.groups.length - 1 && <div className="dockable-panel-resize" onPointerDown={(event) => resizeGroup(index, event)} role="separator" aria-orientation="horizontal" />}
        ))}
      </div>
    </div>
  );
};
export default DockableSidebar;
