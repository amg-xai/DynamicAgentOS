# Food & Groceries (role `food`, contract `food_v1`)

Tell it what you have; it suggests dishes, works out what is missing, prices it and
hands you search links on your grocery site. **It never orders or pays**: with the cart bot
on, approving puts the items in your store cart; checking out is always yours.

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

## Best store and the shopping run

Without a chosen or saved store (or with `site: "auto"`), the cart **compares the grocery
stores** for this list and uses the best:

- **Price:** each missing item is searched per store with `product_search` restricted to
  that store's domain, from web search results only (`snippets_only`; the store's own pages
  are never opened, as their terms forbid bots). Needs a Firecrawl or Tavily key; offline
  it uses labelled sample prices.
- **Popularity and reviews:** each store's public Google Play rating and number of ratings,
  stored with source and date in `packages/sites.json` (Instamart uses the Swiggy app).
- **Score:** 40% price (index 1.0 = cheapest for every item found), 25% items found, 20%
  rating, 15% number of ratings (log scale). A store without a search link cannot host a
  shopping run and ranks last.

The contract recomputes every score from the registry's ratings, re-ranks the comparison and
requires the cart to use the first store; the review checks every link on that store.

**After you approve**, with the cart bot on (below), the items go straight into your cart.
Without it, the chosen store opens in a new tab with your first item already searched, and
Mission Control shows the **shopping run**: one tap opens the next item, and you tick items off.

### Cart bot (hold to approve, then only check out)

Set `AGENTOS_ASSISTED_BROWSING=1` in `.env`, install the extra
(`pip install -e "./backend[browser]"`, which drives your installed Chrome or Edge) and restart
in live mode. Approving a Food result on Blinkit (Zepto refuses automated browsers, so a Zepto result opens in your own browser with the item list) or a Shopping pick sold on Amazon.in
then opens an AgentOS browser window that, for each item, opens the store, picks the listing
that matches the approved pick, presses the store's own Add button and sets the quantity, then
opens the cart. A small checklist in Mission Control shows each item (added, not found).

- It never opens checkout, payment, address or account pages, and stops if one appears.
- Sign-in, OTP, delivery location, CAPTCHA or "you have been blocked" pages are yours: the bot
  waits up to 3 minutes while you deal with them in its window, and never fills or solves them.
- The window keeps its own profile (`.agentos/browser-profile`), so you sign in and set your
  location once. It is separate from your everyday browser.
- Blinkit's terms forbid bots and Zepto's robots.txt disallows its cart (see the Site Registry);
  running the bot there is your choice. Blinkit blocks automated browsers it detects: then the
  run asks you to clear its check, or reports the items as not added.
- Offline demo mode never opens a store.

## Data sources

| Mode | Prices |
| --- | --- |
| `offline` (default) | Sample grocery listings, labelled "offline sample prices, not real" |
| `free` / `live` | `product_search` (SerpAPI / Firecrawl / Tavily), as for [Shopping](shopping.md) |

Status: offline behaviour is tested end to end. Live grocery pricing quality and the
catalogue's coverage of real kitchens are not yet validated.

## Edit the cart before approving

When the cart bot will fill your cart (Blinkit or Amazon), the Food result card in Approvals
shows **Your cart: N items** with an **Edit cart** button. Before you approve you can:

- change how many packs of an item (− / +, 1 to 20),
- remove an item you already have,
- add an item the plan missed (type it and press Add); it is searched on the store by name.

The card then says "(edited by you)", and **Undo my changes** puts back the reviewed list.
Approving fills your cart with exactly your list; items you kept keep their reviewed pick.
Nothing is ordered or paid: checking out is always yours.

## Several things in one goal

Name more than one thing ("buy boat earbuds, a usb c charger and 2 packets of milk") and each
one goes in the cart of the store that suits it: groceries and household staples in Blinkit,
everything else in Amazon. A store you name ("... from amazon") wins over that guess. A list
that mixes groceries with other things is routed to Shopping, which researches the main
thing (the first non-grocery one) and puts the rest in their carts by name. The result card
shows every cart, store by store, and you can edit it before approving. One approval fills
them one after another in AgentOS's browser window; checking out stays yours.
A grocery-only goal that names a grocery store ("order atta and dal from zepto") uses that
store. On Amazon the cart bot prefers ordinary results to sponsored ones.
