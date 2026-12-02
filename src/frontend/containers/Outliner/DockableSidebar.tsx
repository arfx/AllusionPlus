import React, { ReactNode, useEffect, useRef, useState } from 'react';

export type SidebarPanelId = 'locations' | 'explorer' | 'saved-searches' | 'tags' | 'file-editors';
type PanelGroup = { id: string; title: string; panels: SidebarPanelId[]; activePanel: SidebarPanelId; height?: number; collapsed?: boolean };
type SidebarLayout = { groups: PanelGroup[] };
type DropTarget = { groupId: string; zone: 'center' | 'top' | 'bottom' };
const STORAGE_KEY = 'allusion-dockable-sidebar-layout-v1';
const PANEL_TITLES: Record<SidebarPanelId, string> = { locations: 'Locations', explorer: 'Explorer', 'saved-searches': 'Saved Searches', tags: 'Tags', 'file-editors': 'File Editor' };
const PANEL_IDS: SidebarPanelId[] = ['locations', 'explorer', 'saved-searches', 'tags', 'file-editors'];
const DEFAULT_LAYOUT: SidebarLayout = { groups: [
  { id: 'browse', title: '', panels: ['locations', 'explorer', 'saved-searches'], activePanel: 'locations', height: 45 },
  { id: 'organize', title: '', panels: ['tags'], activePanel: 'tags', height: 35 },
  { id: 'file-editing', title: '', panels: ['file-editors'], activePanel: 'file-editors', height: 20 },
] };
const PANEL_DRAG_TYPE = 'application/x-allusion-sidebar-panel';

const normalizeLayout = (candidate: unknown): SidebarLayout => {
  if (!candidate || typeof candidate !== 'object' || !Array.isArray((candidate as SidebarLayout).groups)) return DEFAULT_LAYOUT;
  const seen = new Set<SidebarPanelId>();
  const groups = (candidate as SidebarLayout).groups.filter((group) => group && typeof group.id === 'string' && Array.isArray(group.panels))
    .map((group) => {
      const panels = group.panels.filter((id): id is SidebarPanelId => {
        if (!PANEL_IDS.includes(id) || seen.has(id)) return false;
        seen.add(id); return true;
      });
      return { id: group.id, title: '', panels, activePanel: panels.includes(group.activePanel) ? group.activePanel : panels[0],
        height: typeof group.height === 'number' && Number.isFinite(group.height) ? Math.max(15, Math.min(85, group.height)) : undefined, collapsed: group.collapsed === true };
    }).filter((group) => group.panels.length > 0);
  const missing = PANEL_IDS.filter((id) => !seen.has(id));
  if (!groups.length) return DEFAULT_LAYOUT;
  if (missing.includes('file-editors')) {
    groups.push({ id: 'file-editing', title: '', panels: ['file-editors'], activePanel: 'file-editors', height: 20, collapsed: false });
  }
  const otherMissing = missing.filter((id) => id !== 'file-editors');
  if (otherMissing.length) groups[0].panels.push(...otherMissing);
  return { groups };
};

const DockableSidebar = ({ panels, activatePanel }: { panels: Record<SidebarPanelId, ReactNode>; activatePanel?: SidebarPanelId | null }) => {
  const [layout, setLayout] = useState<SidebarLayout>(() => {
    try { const stored = localStorage.getItem(STORAGE_KEY); return stored ? normalizeLayout(JSON.parse(stored)) : DEFAULT_LAYOUT; }
    catch { return DEFAULT_LAYOUT; }
  });
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const resizeCleanup = useRef<(() => void) | null>(null);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(layout)); }
    catch (error) { console.warn('Could not persist sidebar panel layout', error); }
  }, [layout]);
  useEffect(() => () => resizeCleanup.current?.(), []);

  useEffect(() => {
    if (!activatePanel) return;
    setLayout((current) => ({
      groups: current.groups.map((group) => group.panels.includes(activatePanel)
        ? { ...group, activePanel: activatePanel, collapsed: false }
        : group),
    }));
  }, [activatePanel]);

  const selectPanel = (groupId: string, panelId: SidebarPanelId) => setLayout((current) => ({
    groups: current.groups.map((group) => group.id === groupId ? { ...group, activePanel: panelId } : group),
  }));

  const movePanel = (panelId: SidebarPanelId, targetGroupId: string, targetIndex: number) => setLayout((current) => {
    const groups = current.groups.map((group) => ({ ...group, panels: [...group.panels] }));
    const source = groups.find((group) => group.panels.includes(panelId));
    const target = groups.find((group) => group.id === targetGroupId);
    if (!target) return current;
    if (source) {
      const oldIndex = source.panels.indexOf(panelId);
      source.panels.splice(oldIndex, 1);
      if (source.activePanel === panelId) source.activePanel = source.panels[Math.min(oldIndex, source.panels.length - 1)] ?? source.panels[0];
    }
    target.panels.splice(Math.max(0, Math.min(targetIndex, target.panels.length)), 0, panelId);
    target.activePanel = panelId;
    return { groups: groups.filter((group) => group.panels.length > 0) };
  });

  const toggleGroup = (groupId: string) => setLayout((current) => ({
    groups: current.groups.map((group) => group.id === groupId ? { ...group, collapsed: !group.collapsed } : group),
  }));

  const dropPanel = (panelId: SidebarPanelId, target: DropTarget) => setLayout((current) => {
    const groups = current.groups.map((group) => ({ ...group, panels: [...group.panels] }));
    const source = groups.find((group) => group.panels.includes(panelId));
    if (source) {
      const oldIndex = source.panels.indexOf(panelId);
      source.panels.splice(oldIndex, 1);
      if (source.activePanel === panelId) source.activePanel = source.panels[Math.min(oldIndex, source.panels.length - 1)] ?? source.panels[0];
    }
    if (target.zone === 'center') {
      const destination = groups.find((group) => group.id === target.groupId);
      if (!destination) return current;
      destination.panels.push(panelId);
      destination.activePanel = panelId;
    } else {
      const targetIndex = groups.findIndex((group) => group.id === target.groupId);
      if (targetIndex < 0) return current;
      groups.splice(targetIndex + (target.zone === 'bottom' ? 1 : 0), 0,
        { id: 'group-' + Date.now(), title: '', panels: [panelId], activePanel: panelId, height: 30 });
    }
    return { groups: groups.filter((group) => group.panels.length > 0) };
  });

  const resizeGroup = (index: number, event: React.PointerEvent<HTMLDivElement>) => {
    const container = sidebarRef.current;
    if (!container || index >= layout.groups.length - 1) return;
    event.preventDefault();
    resizeCleanup.current?.();
    const startY = event.clientY;
    const first = layout.groups[index].height ?? 100 / layout.groups.length;
    const second = layout.groups[index + 1].height ?? 100 / layout.groups.length;
    const total = Math.max(1, container.getBoundingClientRect().height);
    const onMove = (moveEvent: PointerEvent) => {
      const delta = ((moveEvent.clientY - startY) / total) * 100;
      const a = Math.max(15, Math.min(85, first + delta));
      const b = Math.max(15, Math.min(85, second - delta));
      setLayout((current) => ({ groups: current.groups.map((group, i) =>
        i === index ? { ...group, height: a } : i === index + 1 ? { ...group, height: b } : group) }));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      resizeCleanup.current = null;
    };
    resizeCleanup.current = onUp;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleGroupDragOver = (event: React.DragEvent<HTMLElement>, groupId: string) => {
    if (!event.dataTransfer.types.includes(PANEL_DRAG_TYPE)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientY - rect.top) / Math.max(1, rect.height);
    setDropTarget({ groupId, zone: ratio < 0.22 ? 'top' : ratio > 0.78 ? 'bottom' : 'center' });
  };

  return <div className="dockable-sidebar" ref={sidebarRef}>
    <div className="dockable-sidebar-groups">
      {layout.groups.map((group, index) => <React.Fragment key={group.id}>
        <section className={`dockable-panel-group ${group.collapsed ? "collapsed" : ""}`} style={{ flex: group.collapsed ? "0 0 auto" : (group.height ?? 1) + ' 1 0' }}
          onDragOver={(event) => handleGroupDragOver(event, group.id)}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropTarget(null); }}
          onDrop={(event) => {
            const panelId = event.dataTransfer.getData(PANEL_DRAG_TYPE) as SidebarPanelId;
            if (panelId && PANEL_IDS.includes(panelId) && dropTarget?.groupId === group.id) {
              event.preventDefault(); event.stopPropagation(); dropPanel(panelId, dropTarget);
            }
            setDropTarget(null);
          }}>
          <div className="dockable-panel-tabs" onClick={() => toggleGroup(group.id)} title={group.collapsed ? "Gruppe ausklappen" : "Gruppe einklappen"} aria-expanded={!group.collapsed}>
            {group.panels.map((panelId, tabIndex) => <button type="button" key={panelId}
              className={`dockable-panel-tab ${group.activePanel === panelId ? 'active' : ''}`}
              draggable onClick={(event) => { event.stopPropagation(); if (group.collapsed) toggleGroup(group.id); selectPanel(group.id, panelId); }}
              onDragStart={(event) => { event.dataTransfer.setData(PANEL_DRAG_TYPE, panelId); event.dataTransfer.effectAllowed = 'move'; }}
              onDragEnd={() => setDropTarget(null)}
              onDragOver={(event) => { if (event.dataTransfer.types.includes(PANEL_DRAG_TYPE)) event.preventDefault(); }}
              onDrop={(event) => {
                const dragged = event.dataTransfer.getData(PANEL_DRAG_TYPE) as SidebarPanelId;
                if (dragged && PANEL_IDS.includes(dragged)) {
                  event.preventDefault(); event.stopPropagation(); movePanel(dragged, group.id, tabIndex);
                }
                setDropTarget(null);
              }} title="Click to open; drag to reorder or dock">{PANEL_TITLES[panelId]}</button>)}
          </div>
          {!group.collapsed && <div className="dockable-panel-content">
            {group.panels.map((panelId) => <div key={panelId} className="dockable-panel-view"
              style={{ display: group.activePanel === panelId ? 'flex' : 'none' }}>{panels[panelId]}</div>)}
          </div>}
          {dropTarget?.groupId === group.id && <div className={`dockable-drop-preview ${dropTarget.zone}`}>
            {dropTarget.zone === 'center' ? 'In diese Gruppe verschieben' : 'Neue Gruppe hier erstellen'}
          </div>}
        </section>
        {index < layout.groups.length - 1 && !group.collapsed && !layout.groups[index + 1].collapsed && <div className="dockable-panel-resize"
          onPointerDown={(event) => resizeGroup(index, event)} role="separator" aria-orientation="horizontal" />}
      </React.Fragment>)}
    </div>
  </div>;
};
export default DockableSidebar;
