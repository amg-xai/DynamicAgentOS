# Shopping Assistant (role `shopping`, contract `shopping_v1`)

Researches products and returns a verified, ranked shortlist. **It never purchases**:
there is no purchase, cart or checkout tool, and links come only from search results.

```
requirements -> search -> compare -> reviews -> recommend + verification (human review)
```

| Agent | Tools | Does |
| --- | --- | --- |
| `shop_requirements` | none | Query, budget (parsed from "under 10k", "below ₹15,000", "1.5 lakh"), must-have/nice/exclude |
| `shop_search` | `product_search` | Official-API search plus your own `candidates`; sanitise and flag injection |
| `shop_compare` | `price_history` | Reject flagged/excluded/over-budget/missing must-haves; score value; observed price trend |
| `shop_reviews` | none | Pros/cons from review snippets, confidence from review volume |
| `shop_recommend` | none | Top 5, best price, price-alert check, verification |

All agents are READ only. Arithmetic and ranking are deterministic code. Score =
value vs budget (40) + rating (30) + review volume (15) + nice-to-haves (15).

## Data sources (no scraping)

| Mode | Source |
| --- | --- |
| `offline` (default) | Scripted sample catalogue, labelled "not real prices" |
| `free` / `live` | The first key you set, in this order: SerpAPI Google Shopping (`SERPAPI_API_KEY`); Firecrawl search with each page's price extracted (`FIRECRAWL_API_KEY`, labelled "page" or "from snippet"; uses Firecrawl credits); Tavily with prices from snippets (`TAVILY_API_KEY`) |

Set `AGENTOS_PRODUCT_SEARCH_MODE`. Without any key, health reports `missing_credentials`
(it no longer claims "ready"). Offers without a readable price are dropped, never guessed. Failures fall back to a labelled cached or sample
result. You can always add products yourself as `candidates` (title, price, url, specs).

**Price history** is what AgentOS itself observed in earlier *live* shopping missions,
one lowest price per day, shown as such. It is not a third-party price history.

## Untrusted listings

Titles, sellers, specs and review snippets are sanitised and scanned; flagged listings
are never shortlisted and are shown under "Not shortlisted". Non-http(s) links are
dropped. `comparison.csv` neutralises spreadsheet formulas (`=`, `+`, `-`, `@`).

## Price alerts

`POST /workflows/shopping/watch` with `{name, request, target_price, every_minutes}`
creates a standing mission (minimum hourly) and stores its exact search as the
visible, deletable preference `shopping.watch_<id>`. Each run re-searches without a review step
(nothing leaves AgentOS) and posts an inbox notification when the best eligible price is
at or below the target. `DELETE /workflows/shopping/watch/{id}` removes both.

Status: offline behaviour is tested; live SerpAPI/Tavily results and real-world ranking
quality are not yet validated.

## Amazon cart link

When the approved top pick is an Amazon product, approving opens Amazon's own add-to-cart
link (`/gp/aws/cart/add.html?ASIN.1=…&Quantity.1=…`) instead of the product page. Amazon
asks you to confirm, the product lands in your cart, and checkout stays yours. No bot drives
the store for this.
