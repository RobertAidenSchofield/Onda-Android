import React from 'react';
import { useServerInfo } from '@/lib/jellyfin/server-info';
import { CachedImage } from './cached-image';
import { cn } from '@aiostreams/ui/core/styling';

/** The configuration's logo, or Onda's iOS app icon when it has none or fails. */
export function BrandLogo({ className }: { className?: string }) {
  const { name, logo } = useServerInfo();
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => setFailed(false), [logo]);
  const fallback = __STANDALONE__ ? './logo.png' : '/logo.png';
  return (
    <CachedImage
      data-ui="brand-logo"
      src={logo && !failed ? logo : fallback}
      alt={name ?? 'Onda'}
      onError={() => setFailed(true)}
      className={cn('rounded-xl', className)}
    />
  );
}
