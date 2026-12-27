import { useLayoutEffect, type ComponentProps } from 'react';
import { SideEdge } from '../PanelColumn.tsx';
import { usePanel } from '../PanelsContext.tsx';
import { outsideSpec, RAIL_WIDTH, sideWidths } from '../panels.ts';
import { OutsideColumn } from './OutsideColumn.tsx';

/** Her column at the width asked for (it gives width back before the page would be too narrow), with its splitter. */
export function OutsideFrame({ page, viewWidth, noCrew, crewKept, ...column }: { page: string; viewWidth: number; noCrew: boolean; crewKept: boolean } & Omit<ComponentProps<typeof OutsideColumn>, 'width' | 'edge'>) {
  const crew = usePanel(page, 'crew');
  const own = usePanel('outside', 'outside');
  const spec = outsideSpec(viewWidth);
  const at = (wish: number | undefined) => sideWidths({ avail: viewWidth - RAIL_WIDTH, noCrew, keepCrew: crewKept, crew: crew.draft !== null ? { w: crew.draft } : crew.wish, wuli: { wish, spec } }).wuli;
  const width = at(own.draft ?? own.wish?.w);
  // The page's own side panels end where her column begins.
  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--outside-w', `${width}px`);
  }, [width]);
  useLayoutEffect(() => () => void document.documentElement.style.removeProperty('--outside-w'), []);
  return <OutsideColumn {...column} width={width} edge={<SideEdge panel="outside" name={column.view.name} side="right" width={width} max={at(spec.max)} spec={spec} state={own} />} />;
}
