# Food & Groceries (role `food`, contract `food_v1`)

Tell it what you have; it suggests dishes, works out what is missing, prices it and
hands you search links on your grocery site. **It never orders**: there is no cart,
order or payment tool. You open the links and check out yourself.

```
pantry -> recipes -> cart -> review + verification (human review)
```

| Agent | Tools | Does |
| --- | --- | --- |
| `food_pantry` | none | Parses "200 g paneer", "2 onions", "pyaz" into catalogue ingredients with quantity and unit; lists what it does not recognise |
| `food_chef` | `web_research` | Ranks catalogue dishes by how many of *your* ingredients they use (then fewest to buy), honouring diet and exclusions; scales to servings. Web results are extra, untrusted "ideas" links only |
| `food_cart` | `product_search` | For each missing, non-staple ingredient: cheapest listing that names it, plus a search link on your grocery site from the [Site Registry](activity.md#site-registry) |
| `food_review` | none | Recomputes the list, every link, the total and the budget |

All agents are READ only. Parsing, ranking, scaling, prices, totals and links are
deterministic code; the contract recomputes each of them before accepting a result.

## Dishes and ingredients

`backend/src/agentos/data/recipes.json` is a curated catalogue of 17 common Indian dishes
(quantities per 2 servings, method steps, diet tags `veg`, `vegan`, `jain`, `non_veg`)
and 36 ingredients with local aliases (`pyaz` → onion, `aloo` → potato, `palak` → spinach).
Kitchen staples (salt, spices, cooking oil, water) are listed as "check your kitchen" and
never bought. Jain dishes contain no onion, garlic or root vegetables.

## Choosing a dish

The engine's approvals carry only approve/deny, so the choice happens **before** planning:

1. `GET /workflows/food/ingredients` feeds the form's suggestion box (most-used first,
   staples last; every option parses back to itself).
2. `POST /workflows/food/suggest {ingredients, diet, exclude}` returns your parsed pantry
   and the top 3 dishes (read-only, any role).
3. `POST /workflows/food {goal, ingredients, servings, diet, budget_max?, site?, exclude,
   dish_id?}` plans the mission. Without `dish_id` the top match is used and labelled
   "top match"; without `site` your saved grocery site is used, else Blinkit. Requests
   that can never work (unknown or non-grocery site, a dish outside your diet, nothing
   recognised) fail with 422 before anything is created.

## Evidence

`recipe-plan.md` (dish, method, what you have, what to buy with links, verification),
`shopping-list.csv` (spreadsheet formulas in untrusted cells are neutralised),
`handoff.json` (one search link per item) and `verification.json`. Checks:
`cart_matches_recipe`, `links_on_your_site`, `prices_have_a_source`, `within_budget`
(over budget is flagged, not hidden) and `nothing_ordered`.

After you approve, Mission Control shows "Open on Blinkit ↗" per item (new tab, no
referrer). "Build cart in your browser" stays disabled with the site's own reason: see
[assisted browsing](activity.md#assisted-browsing).

## Data sources

| Mode | Prices |
| --- | --- |
| `offline` (default) | Sample grocery listings, labelled "offline sample prices, not real" |
| `free` / `live` | `product_search` (SerpAPI / Firecrawl / Tavily), as for [Shopping](shopping.md) |

Status: offline behaviour is tested end to end. Live grocery pricing quality and the
catalogue's coverage of real kitchens are not yet validated.
