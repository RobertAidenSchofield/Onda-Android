import { cn } from '@aiostreams/ui/core/styling';
import { PAGE_TOP } from '@/components/shell/page';

/** The guide wants a screen at least this wide. */
export const WIDE = '(min-width: 1024px)';

/** The window less the bars around the page, so only the list scrolls. */
const PAGE_HEIGHT =
  'h-[calc(100dvh-var(--nav-bar)-var(--mini-bar,0px)-var(--top-bar,0px))]';

/** Live TV's page, which fills the window. */
export const PAGE = cn(
  'relative z-[1] flex flex-col gap-4 px-4 lg:ps-0 lg:pe-10',
  PAGE_TOP,
  PAGE_HEIGHT
);
