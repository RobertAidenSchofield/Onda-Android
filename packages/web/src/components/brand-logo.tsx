import React from 'react';
import { cn } from '@aiostreams/ui/core/styling';

/** Always renders Onda's iOS app icon so the server's AIOStreams logo never overrides it. */
export function BrandLogo({ className }: { className?: string }) {
  const src = __STANDALONE__ ? './logo.png' : '/logo.png';
  return (
    <img
      data-ui="brand-logo"
      src={src}
      alt="Onda"
      className={cn('rounded-xl', className)}
    />
  );
}
