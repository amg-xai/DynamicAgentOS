import { describe, expect, it } from "vitest";
import { amazonAsin, amazonCartLink } from "./amazonCart";

describe("Amazon add-to-cart link", () => {
  it("reads the product id from Amazon product links only", () => {
    expect(amazonAsin("https://www.amazon.in/Noise-Buds/dp/B0CQJZD55X?th=1")).toBe("B0CQJZD55X");
    expect(amazonAsin("https://www.amazon.in/gp/product/B0CQJZD55X")).toBe("B0CQJZD55X");
    expect(amazonAsin("https://www.amazon.in/s?k=earbuds")).toBeNull();
    expect(amazonAsin("https://evil.example/dp/B0CQJZD55X")).toBeNull();
  });

  it("puts every product and its quantity in one link", () => {
    const link = new URL(amazonCartLink([{ asin: "B0CQJZD55X" }, { asin: "B09XYZ1234", quantity: 3 }])!);
    expect(link.origin + link.pathname).toBe("https://www.amazon.in/gp/aws/cart/add.html");
    expect(Object.fromEntries(link.searchParams)).toEqual({ "ASIN.1": "B0CQJZD55X", "Quantity.1": "1", "ASIN.2": "B09XYZ1234", "Quantity.2": "3" });
    expect(amazonCartLink([])).toBeNull();
  });
});
