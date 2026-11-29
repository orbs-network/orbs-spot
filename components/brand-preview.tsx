import type { PartnerBrand } from "@/lib/partners/types";
import { BrandMark } from "./brand-mark";
import { Button } from "./ui/button";
import { FormPanel } from "./ui/form-panel";

export function BrandPreview({ brand }: { brand: PartnerBrand }) {
  return (
    <div className="app-shell min-h-screen text-foreground">
      <header data-app-header className="flex items-center gap-3 px-4 py-3 [background:var(--nav-background)]">
        <div data-nav-brand className="flex items-center gap-2.5"><BrandMark brand={brand} /></div>
      </header>
      <main id="main-content" className="flex justify-center px-4">
        <section data-form-root className="mx-auto mt-4 w-full max-w-lg space-y-3" aria-label="Brand preview">
          <h1 className="text-lg font-semibold">Swap</h1>
          <div data-form-container className="flex flex-col gap-3 rounded-3xl bg-card p-4">
            {["Sell", "Buy"].map(label => (
              <FormPanel key={label} data-currency-card>
                <p className="text-sm text-muted-foreground">{label}</p>
                <p className="mt-2 text-2xl">0.0</p>
              </FormPanel>
            ))}
            <Button disabled>Trading unavailable in preview</Button>
          </div>
          <p className="text-sm text-muted-foreground">Brand preview · Wallets and live quotes are disabled.</p>
        </section>
      </main>
    </div>
  );
}
