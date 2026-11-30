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
const DND_TYPE = 'application/x-allusion-multisplit-panel';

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

  const childList = React.Children.toArray(children) as React.ReactElement<
    React.PropsWithChildren<MultiSplitPaneProps>
  >[];
  const originalIds = useMemo(
    () => childList.map((child, index) => String(child.props.id ?? child.key ?? index)),
    [children],
  );
  const [storedOrder, setStoredOrder] = useState<string[]>(() => {
    try {
      const value = localStorage.getItem(ORDER_STORAGE_KEY);
      return value ? (JSON.parse(value) as string[]) : originalIds;
    } catch {
      return originalIds;
    }
  });

  useEffect(() => {
    const valid = storedOrder.filter((id) => originalIds.includes(id));
    const missing = originalIds.filter((id) => !valid.includes(id));
    const next = [...valid, ...missing];
    if (next.join('|') !== storedOrder.join('|')) {
      setStoredOrder(next);
    }
    try {
      localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Local storage may be unavailable.
    }
  }, [storedOrder, originalIds]);

  const orderedChildren = childList
    .map((child, index) => ({ child, index, id: originalIds[index] }))
    .sort((a, b) => storedOrder.indexOf(a.id) - storedOrder.indexOf(b.id));
  const expandedChildren = orderedChildren.filter(({ index }) => expansion[index]);
  const lastExpandedPanelId = expandedChildren.length
    ? expandedChildren[expandedChildren.length - 1].id
    : undefined;

  const reorder = (sourceId: string, targetId: string) => {
    if (!sourceId || sourceId === targetId) {
      return;
    }
    setStoredOrder((current) => {
      const next = current.filter((id) => id !== sourceId);
      const targetIndex = next.indexOf(targetId);
      if (targetIndex < 0) {
        return current;
      }
      next.splice(targetIndex, 0, sourceId);
      return next;
    });
  };

  return (
    <div className="multi-split multi-scroll">
      {orderedChildren.map(({ child: typedChild, index, id }) => {
        const isOnlyExpanded = expansion.every((e, i) => e === (i === index ? true : false));
        const paneProps: Partial<MultiSplitPaneProps> = {
          setCollapsed: (isCollapsed: boolean) => handleToggleExpansion(index, !isCollapsed),
          isCollapsed: !expansion[index],
          height: heights[index],
          setHeight: (height: number) => handleSetHeight(index, height),
          className: `${expansion[index] ? 'expanded' : ''} ${
            lastExpandedPanelId === id ? 'last-expanded' : ''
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
                  event.dataTransfer.setData(DND_TYPE, id);
                  event.dataTransfer.effectAllowed = 'move';
                },
                onDragOver: (event: React.DragEvent<HTMLDivElement>) => {
                  typedChild.props.headerProps?.onDragOver?.(event);
                  if (event.dataTransfer.types.includes(DND_TYPE)) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'move';
                  }
                },
                onDrop: (event: React.DragEvent<HTMLDivElement>) => {
                  typedChild.props.headerProps?.onDrop?.(event);
                  const sourceId = event.dataTransfer.getData(DND_TYPE);
                  if (sourceId) {
                    event.preventDefault();
                    reorder(sourceId, id);
                  }
                },
                title: 'Drag to reorder panel',
              },
            })}
          </React.Fragment>
        );
      })}
    </div>
  );
};

export default MultiSplit;
