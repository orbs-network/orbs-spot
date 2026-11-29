import type { PartnerBrand } from "@/lib/partners/types";
import { cn } from "@/lib/utils";

export function BrandMark({ brand }: { brand: PartnerBrand }) {
  return (
    <>
      {brand.logoSrc && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={brand.logoSrc}
          alt={brand.logoAlt}
          width={160}
          height={40}
          fetchPriority="high"
          className={cn(
            "h-7 max-w-[112px] object-contain sm:h-10 sm:max-w-none",
            brand.navLogoClassName,
          )}
        />
      )}
      {!brand.logoSrc && (
        <span className="text-lg font-semibold tracking-normal text-foreground">
          {brand.name}
        </span>
      )}
      {brand.logoSrc && brand.navWordmark && (
        <span data-nav-wordmark className="text-xl font-normal uppercase tracking-[0.12em] text-foreground">
          {brand.navWordmark}
        </span>
      )}
    </>
  );
}
