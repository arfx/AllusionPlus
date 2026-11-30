import React, { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { MultiSplitPaneProps } from './MultiSplitPane';

/**
 * New vision:
 * - Stick collapsed panels at the bottom
 * - No draggable separators
 */

interface MultiSplitProps {
  /** Whether each panel is expanded or not. Size N */
  expansion: boolean[];
  /** when a panel is (un)expanded */
  onUpdateExpansion: (expansion: boolean[]) => void;
  heights: number[];
  setHeights: (expansion: number[]) => void;
  /** Must be of type widgets/MultiSplit/Pane */
  children: ReactNode[];
}

const ORDER_STORAGE_KEY = 'allusion-multisplit-panel-order-v1';

const MultiSplit: React.FC<MultiSplitProps> = ({
  children,
  expansion,
  onUpdateExpansion,
  heights,
  setHeights,
}) => {
  const handleToggleExpansion = useCallback(
    (index: number, expand: boolean) => {
      const newExpansion = [...expansion];
      newExpansion[index] = expand;
      onUpdateExpansion(newExpansion);
    },
    [expansion, onUpdateExpansion],
  );

  const handleSetHeight = useCallback(
    (index: number, height: number) => {
      const newHeights = [...heights];
      newHeights[index] = height;
      setHeights(newHeights);
    },
    [heights, setHeights],
  );

  const childList = React.Children.toArray(children) as React.ReactElement<React.PropsWithChildren<MultiSplitPaneProps>>[];
  const originalIds = useMemo(() => childList.map((child, index) => String(child.props.id ?? child.key ?? index)), [children]);
  const [storedOrder, setStoredOrder] = useState<string[]>(() => {
    try {
      const value = localStorage.getItem(ORDER_STORAGE_KEY);
      return value ? JSON.parse(value) as string[] : originalIds;
    } catch { return originalIds; }
  });
  const [draggedId, setDraggedId] = useState<string | null>(null);
  useEffect(() => {
    const valid = storedOrder.filter((id) => originalIds.includes(id));
    const missing = originalIds.filter((id) => !valid.includes(id));
    const next = [...valid, ...missing];
    if (next.join('|') !== storedOrder.join('|')) setStoredOrder(next);
    try { localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(next)); } catch { /* storage may be unavailable */ }
  }, [storedOrder, originalIds]);

  const orderedChildren = childList.map((child, index) => ({ child, index, id: originalIds[index] }))
    .sort((a, b) => storedOrder.indexOf(a.id) - storedOrder.indexOf(b.id));
  // Collapsed sections collect at the bottom, matching the original MultiSplit design intent.
  const displayChildren = [...orderedChildren.filter(({ index }) => expansion[index]), ...orderedChildren.filter(({ index }) => !expansion[index])];
  const reorder = (targetId: string) => {
    if (!draggedId || draggedId === targetId) return;
    setStoredOrder((current) => {
      const next = current.filter((id) => id !== draggedId);
      const targetIndex = next.indexOf(targetId);
      next.splice(Math.max(0, targetIndex), 0, draggedId);
      return next;
    });
  };

  return (
    <div className="multi-split multi-scroll">
      {displayChildren.map(({ child: typedChild, index, id }) => {
        const typedChild = child as React.ReactElement<
          React.PropsWithChildren<MultiSplitPaneProps>
        >;
        const isOnlyExpanded = expansion.every((e, i) => e === (i === index ? true : false));
        const paneProps: Partial<MultiSplitPaneProps> = {
          setCollapsed: (isCollapsed: boolean) => handleToggleExpansion(index, !isCollapsed),
          isCollapsed: !expansion[index],
          height: heights[index],
          setHeight: (height: number) => handleSetHeight(index, height),
          className: `${expansion[index] ? 'expanded' : ''} ${
            lastExpandedPanelIndex === index ? 'last-expanded' : ''
          } ${isOnlyExpanded ? 'only-expanded' : ''}`,
        };
        return (
          <React.Fragment key={`split-pane-${typedChild.key || typedChild.props.id || index}`}>
            {React.cloneElement(typedChild, {
              ...paneProps,
              headerProps: {
                ...(typedChild.props.headerProps || {}),
                draggable: true,
                onDragStart: (event: React.DragEvent<HTMLDivElement>) => {
                  typedChild.props.headerProps?.onDragStart?.(event);
                  event.dataTransfer.setData('application/x-allusion-multisplit-panel', id);
                  event.dataTransfer.effectAllowed = 'move';
                  setDraggedId(id);
                },
                onDragOver: (event: React.DragEvent<HTMLDivElement>) => {
                  typedChild.props.headerProps?.onDragOver?.(event);
                  if (event.dataTransfer.types.includes('application/x-allusion-multisplit-panel')) event.preventDefault();
                },
                onDrop: (event: React.DragEvent<HTMLDivElement>) => {
                  typedChild.props.headerProps?.onDrop?.(event);
                  if (event.dataTransfer.types.includes('application/x-allusion-multisplit-panel')) {
                    event.preventDefault();
                    reorder(event.dataTransfer.getData('application/x-allusion-multisplit-panel') || draggedId || '');
                  }
                  setDraggedId(null);
                },
                onDragEnd: () => setDraggedId(null),
                title: 'Drag to reorder panel',
              },
            })}
          </React.Fragment>
        );
      }) || null}
    </div>
  );
};

export default MultiSplit;
