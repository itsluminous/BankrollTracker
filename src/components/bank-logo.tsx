'use client';

import { useState } from 'react';
import { bankLogoSrc } from '@/lib/bank-logos';
import { cn } from '@/lib/utils';
import { OthersLogo } from './logos/OthersLogo';

const SIZES = {
  /** Account and login cards. */
  md: 'h-10 w-10 p-1.5',
  /**
   * Inline, next to a bank name in a picker. The padding keeps a square logo's
   * corners inside the round disc (14px square, 20px circle).
   */
  sm: 'h-5 w-5 p-[3px]',
} as const;

/**
 * The bank's logo from the bundled pack (public/bank-logos, built by
 * scripts/build_logo_pack.py), or a neutral building for a bank the pack has
 * no logo for. The white disc keeps every logo readable in the dark theme.
 */
export const BankLogo = ({
  bankName,
  className,
  size = 'md',
}: {
  bankName: string;
  className?: string;
  size?: keyof typeof SIZES;
}) => {
  const src = bankLogoSrc(bankName);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = src !== null && failedSrc !== src;
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border bg-white',
        SIZES[size],
        className,
      )}
      data-testid="bank-logo"
      data-bank-logo={showImage ? src : 'fallback'}
    >
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element -- a small bundled SVG; the static export has no image optimizer
        <img
          src={src}
          alt={bankName}
          className="h-full w-full object-contain"
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <OthersLogo className="h-full w-full" role="img" aria-label={bankName} />
      )}
    </span>
  );
};

/** A bank name with its small logo in front, for pickers and one-line labels. */
export const BankNameWithLogo = ({ bankName, label }: { bankName: string; label?: string }) => (
  <span className="inline-flex min-w-0 items-center gap-2">
    <BankLogo bankName={bankName} size="sm" />
    <span className="truncate">{label ?? bankName}</span>
  </span>
);
