// Amazon's own add-to-cart link: opening it puts the products in your Amazon cart (after you
// confirm on Amazon). No bot drives the store, and nothing is bought: checkout stays yours.
// Up to 10 products in one link, each with a quantity.

export interface CartProduct {
  asin: string;
  quantity?: number;
}

/** The product id in an Amazon product link (/dp/ID or /gp/product/ID), if there is one. */
export function amazonAsin(url: string | undefined | null): string | null {
  try {
    const parsed = new URL(url ?? "");
    const host = parsed.hostname;
    if (host !== "amazon.in" && !host.endsWith(".amazon.in")) return null;
    return parsed.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:[/?]|$)/)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function amazonCartLink(products: CartProduct[]): string | null {
  const q = new URLSearchParams();
  products.slice(0, 10).forEach((p, i) => {
    q.set(`ASIN.${i + 1}`, p.asin);
    q.set(`Quantity.${i + 1}`, String(Math.min(20, Math.max(1, Math.round(p.quantity ?? 1)))));
  });
  return products.length ? `https://www.amazon.in/gp/aws/cart/add.html?${q}` : null;
}
