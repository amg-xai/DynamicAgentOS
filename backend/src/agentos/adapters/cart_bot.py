"""Cart bot: after you approve, put each item into your cart on the store's own site.

It drives a visible Chrome (or Edge) window with its own profile in `.agentos/browser-profile`,
so you sign in and set your delivery location there once and it stays. For each item it opens
the store's search (or the product page), picks the listing that best matches the approved
pick, presses the store's own Add button and sets the quantity. Then it opens the cart and
leaves the window to you: approving the cart (checkout, address, payment) is always yours.

Guard rails:
- Opt-in: AGENTOS_ASSISTED_BROWSING=1, and only on the stores listed in BOT_SITES.
- It never opens checkout, payment, address or account pages; if one appears it stops.
- Login, OTP, location or CAPTCHA screens are handed to you: it waits (up to WAIT_FOR_YOU)
  while you deal with them in the window, and never fills or solves them.
- Store pages are untrusted data: their text is only compared with the item names.
- One run at a time; it uses normal page clicks at a human pace.
Some stores' terms do not allow automated browsing (the Site Registry records which); running it
there is your choice, made when you switch it on.
"""

import os
import queue
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

FLAG = "AGENTOS_ASSISTED_BROWSING"
# Zepto answers automated browsers with HTTP 429, so a Zepto result opens in your own
# browser with the guided item list instead of going through the bot.
BOT_SITES = ("blinkit", "amazon_in")
STORE_NAMES = {"blinkit": "Blinkit", "zepto": "Zepto", "amazon_in": "Amazon"}
CART_URLS = {
    "blinkit": "https://blinkit.com/",
    "zepto": "https://www.zepto.com/",
    "amazon_in": "https://www.amazon.in/gp/cart/view.html",
}
WAIT_FOR_YOU = 180.0  # seconds to wait for you to sign in, set a location or solve a check
STEP_PAUSE = 1.2  # seconds between actions, so the store sees an ordinary pace
MAX_ITEMS = 30

# Pages it must never act on: checkout, payment, address and account pages.
FORBIDDEN_URL = re.compile(
    r"checkout|payment|/pay\b|/buy/|address|/ap/signin|/account|wallet|upi", re.IGNORECASE
)
# Screens that need you: sign-in, OTP, delivery location, robot checks.
NEEDS_YOU = re.compile(
    r"provide your delivery location|select (?:your )?location|enter (?:your )?(?:phone|mobile) "
    r"number|enter otp|verify (?:that )?you(?:'| a)re (?:a )?human|type the characters|captcha|"
    r"are you a robot|sign in to continue|login to continue|you have been blocked|"
    r"complete the challenge|access denied",
    re.IGNORECASE,
)

ItemStatus = Literal["waiting", "adding", "added", "not_found", "failed", "skipped"]
JobState = Literal["starting", "waiting_for_you", "adding", "done", "failed"]


@dataclass
class CartItem:
    name: str  # what you asked for: "Milk"
    query: str  # what to search for
    title: str | None = None  # the approved pick's listing title, when known
    quantity: int = 1  # packs to add
    url: str | None = None  # a product or search page on the store, when known
    # Your requirements: a listing that breaks one is never added.
    max_price: float | None = None
    must_have: tuple[str, ...] = ()
    exclude: tuple[str, ...] = ()


@dataclass
class ItemResult:
    name: str
    quantity: int
    status: ItemStatus = "waiting"
    detail: str = ""
    link: str = ""  # where you can add it yourself if the bot cannot
    matched: str = ""  # the store's title for what was added, checked against the cart


@dataclass
class CartJob:
    id: str
    site: str
    mission_id: str
    state: JobState = "starting"
    message: str = "Opening the store…"
    items: list[ItemResult] = field(default_factory=list)
    cart_url: str | None = None
    started: float = field(default_factory=time.time)

    def view(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "site": self.site,
            "mission_id": self.mission_id,
            "state": self.state,
            "message": self.message,
            "cart_url": self.cart_url,
            "started": self.started,
            "items": [vars(i) for i in self.items],
        }


def bot_available() -> tuple[bool, str]:
    """Whether the cart bot can run here, and why not."""
    if os.environ.get(FLAG) != "1":
        return False, f"The cart bot is off. Set {FLAG}=1 in .env and restart AgentOS."
    try:
        import playwright  # noqa: F401
    except ImportError:
        return False, 'Install the browser extra: pip install -e "./backend[browser]"'
    return True, "Ready"


# ------------------------------------------------------------------ matching


def _words(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9]+", text.casefold()) if len(w) > 1}


def match_score(target: str, listing: str) -> float:
    """How well a listing's text matches the item (0..1): share of the target's words it has."""
    want = _words(target)
    if not want:
        return 0.0
    return len(want & _words(listing)) / len(want)


_PRICE = re.compile(r"(?:₹|rs\.?|inr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)", re.IGNORECASE)


def listing_price(text: str) -> float | None:
    """The first price shown in a listing's text (the selling price comes first)."""
    match = _PRICE.search(text)
    return float(match.group(1).replace(",", "")) if match else None


def _has_feature(feature: str, text: str) -> bool:
    words = _words(re.sub(r"^[a-z ]{1,20}:\s*", "", feature.casefold()))
    if not words:
        return True
    share = len(words & _words(text)) / len(words)
    return share == 1 if len(words) < 3 else share >= 0.5


def breaks_requirements(item: CartItem, text: str, price: float | None = None) -> str | None:
    """Why this listing must not go in your cart, or None when it meets your requirements."""
    words = _words(text)
    for word in item.exclude:
        if _words(word) and _words(word) <= words:
            return f"it is {word}, which you excluded"
    for feature in item.must_have:
        if not _has_feature(feature, text):
            return f"it doesn't list {feature}"
    price = price if price is not None else listing_price(text)
    if item.max_price is not None and price is not None and price > item.max_price + 0.5:
        return f"₹{price:,.0f} is over your budget of ₹{item.max_price:,.0f}"
    return None


def names_item(item: CartItem, text: str) -> bool:
    """Whether a listing is the thing asked for: most of the reviewed pick's title, or,
    with no reviewed pick, at least half the words of what you asked for."""
    if item.title:
        return match_score(item.title, text) >= 0.6
    return max(match_score(item.query, text), match_score(item.name, text)) >= 0.5


def best_listing(item: CartItem, listings: list[str]) -> int | None:
    """Index of the listing to add: the closest match that meets your requirements, or
    None if none does."""
    scored = []
    for index, text in enumerate(listings):
        if not names_item(item, text) or breaks_requirements(item, text):
            continue
        by_title = match_score(item.title, text) if item.title else 0.0
        by_name = max(match_score(item.query, text), match_score(item.name, text))
        scored.append((by_title * 2 + by_name, -index, index))
    return max(scored)[2] if scored else None


def why_none(item: CartItem, listings: list[str]) -> str:
    """What to tell you when no listing could be added."""
    named = [t for t in listings if names_item(item, t)]
    if not named:
        return f"No listing matches “{item.title or item.query}”"
    reason = breaks_requirements(item, named[0])
    return f"Not added: the closest listing doesn't meet your requirements ({reason})"


def _listing_text(found: dict[str, Any]) -> str:
    return f"{found.get('title', '')}\n{found.get('price', '')}"


def pick_listing(item: CartItem, found: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The search result to add: the best organic match, or a sponsored (ad) one only when no
    organic result names the item."""
    for pool in ([f for f in found if not f.get("sponsored")], found):
        index = best_listing(item, [_listing_text(f) for f in pool])
        if index is not None:
            return pool[index]
    return None


# ------------------------------------------------------------------ the browser

# Marks every store "Add" button and returns the text of the product card around it.
_MARK_ADDS = """
() => {
  const out = [];
  const leaves = [...document.querySelectorAll('button, div, span, a')].filter(e =>
    !e.closest('[data-agentos-skip]') &&
    /^(add|add to cart)$/i.test((e.innerText || '').trim()) &&
    ![...e.children].some(c => /^(add|add to cart)$/i.test((c.innerText || '').trim())) &&
    e.offsetParent !== null);
  leaves.forEach((el, i) => {
    let card = el;
    for (let k = 0; k < 8 && card.parentElement; k++) {
      card = card.parentElement;
      const t = (card.innerText || '').trim();
      if (t.split('\\n').length >= 3 && t.length > 15) break;
    }
    el.setAttribute('data-agentos-add', String(i));
    card.setAttribute('data-agentos-card', String(i));
    out.push((card.innerText || '').slice(0, 300));
  });
  return out.slice(0, 40);
}
"""

# After Add, the button becomes "- 1 +": mark that card's "+" so it can be pressed again.
_MARK_PLUS = """
(i) => {
  const card = document.querySelector(`[data-agentos-card="${i}"]`);
  if (!card) return false;
  const plus = [...card.querySelectorAll('button, div, span')].find(e =>
    (e.innerText || '').trim() === '+' ||
    /increase|add one/i.test(e.getAttribute('aria-label') || ''));
  if (!plus) return false;
  plus.setAttribute('data-agentos-plus', '1');
  return true;
}
"""


# The number on a product's "- 2 +" counter: how many the store has in the cart.
_CARD_QTY = """
(i) => {
  const card = document.querySelector(`[data-agentos-card="${i}"]`);
  if (!card) return null;
  const n = (card.innerText || '').split('\\n').map(s => s.trim()).find(s => /^\\d{1,2}$/.test(s));
  return n ? Number(n) : null;
}
"""


# Amazon search results: each product's ASIN and title.
_AMAZON_RESULTS = """
() => [...document.querySelectorAll('[data-component-type="s-search-result"][data-asin]')]
  .filter(r => r.dataset.asin).slice(0, 20)
  .map(r => ({
    asin: r.dataset.asin,
    title: (r.querySelector('h2') || {}).innerText || '',
    price: (r.querySelector('.a-price .a-offscreen') || {}).textContent || '',
    sponsored: !!r.querySelector('.puis-sponsored-label-text, .s-sponsored-label-text')
      || /^\s*Sponsored/.test((r.querySelector('[data-cy="title-recipe"]') || {}).innerText || ''),
  }))
"""


class CartBot:
    """One browser window, owned by one worker thread and reused between runs; one run at a time."""

    def __init__(self, profile_dir: Path) -> None:
        self.profile_dir = profile_dir
        self._jobs: dict[str, CartJob] = {}
        self._lock = threading.Lock()
        self._running: str | None = None
        self._queue: queue.Queue[tuple[CartJob, list[CartItem]]] = queue.Queue()
        self._worker: threading.Thread | None = None

    def job(self, job_id: str) -> CartJob | None:
        return self._jobs.get(job_id)

    def jobs_for(self, mission_id: str) -> list[CartJob]:
        """This mission's latest run per store, oldest first (e.g. one started by a phone
        approval), so the app can show it wherever the result was approved."""
        latest: dict[str, CartJob] = {}
        for job in self._jobs.values():  # in start order
            if job.mission_id == mission_id:
                latest[job.site] = job
        return list(latest.values())

    def latest(self) -> list[CartJob]:
        """The runs of the most recently started result (empty before the first run)."""
        last = next(reversed(self._jobs.values()), None)
        return self.jobs_for(last.mission_id) if last else []

    def start(self, site: str, mission_id: str, items: list[CartItem]) -> CartJob:
        if site not in BOT_SITES:
            raise ValueError(f"The cart bot does not work on {site} yet")
        if not items:
            raise ValueError("Nothing to add")
        with self._lock:
            # Several carts for one result queue up behind each other; another result waits.
            busy = (
                self._running
                and self._jobs[self._running].mission_id != mission_id
                and self._jobs[self._running].state in ("starting", "waiting_for_you", "adding")
            )
            if busy:
                raise RuntimeError("The cart bot is already filling a cart; wait for it to finish")
            job = CartJob(
                id=uuid.uuid4().hex[:12],
                site=site,
                mission_id=mission_id,
                items=[
                    ItemResult(i.name, i.quantity, link=i.url or _search_url(site, i.query))
                    for i in items[:MAX_ITEMS]
                ],
            )
            self._jobs[job.id] = job
            self._running = job.id
            if self._worker is None or not self._worker.is_alive():
                self._worker = threading.Thread(target=self._work, daemon=True, name="cart-bot")
                self._worker.start()
        self._queue.put((job, items[:MAX_ITEMS]))
        return job

    # -------------------------------------------------------------- the worker

    def _work(self) -> None:
        """Playwright objects belong to the thread that made them, so one thread does it all."""
        try:
            from playwright.sync_api import sync_playwright
        except ImportError:
            while True:
                job, _ = self._queue.get()
                job.state, job.message = "failed", bot_available()[1]
        with sync_playwright() as p:
            context: Any = None
            while True:
                job, items = self._queue.get()
                try:
                    if context is None or not _alive(context):
                        context = self._launch(p)
                    self._run(context, job, items)
                except Exception as exc:
                    job.state, job.message = "failed", f"The browser stopped: {_short(exc)}"
                    context = None
                finally:
                    for result in job.items:
                        if result.status in ("waiting", "adding"):
                            result.status = "skipped"

    def _run(self, context: Any, job: CartJob, items: list[CartItem]) -> None:
        page = next((pg for pg in context.pages if not pg.is_closed()), None) or context.new_page()
        page.bring_to_front()
        job.state, job.message = "adding", "Adding your items…"
        for item, result in zip(items, job.items, strict=False):
            result.status = "adding"
            try:
                if job.site == "amazon_in":
                    self._amazon(page, item, result, job)
                else:
                    self._quick_commerce(page, item, result, job)
            except Exception as exc:  # one item failing never stops the rest
                result.status, result.detail = "failed", _short(exc)
            if _stopped(job):  # a safety check stopped the run
                return
            job.state = "adding"
        job.cart_url = CART_URLS[job.site]
        self._open_cart(page, job)
        if job.site == "amazon_in":
            self._confirm_amazon_cart(page, job)
        added = sum(1 for r in job.items if r.status == "added")
        job.state = "done"
        job.message = (
            f"{added} of {len(job.items)} items are in your cart. "
            "Check it in the AgentOS browser window and place the order yourself."
        )

    def _launch(self, p: Any) -> Any:
        self.profile_dir.mkdir(parents=True, exist_ok=True)
        last: Exception | None = None
        for channel in ("chrome", "msedge", None):
            try:
                options: dict[str, Any] = {
                    "user_data_dir": str(self.profile_dir),
                    "headless": False,
                    "viewport": None,
                    "args": ["--start-maximized"],
                }
                if channel:
                    options["channel"] = channel
                return p.chromium.launch_persistent_context(**options)
            except Exception as exc:  # try the next installed browser
                last = exc
        raise RuntimeError(f"No Chrome or Edge to drive ({_short(last)})")

    # -------------------------------------------------------------- safety

    def _check(self, page: Any, job: CartJob) -> None:
        """Stop on checkout or payment pages; wait for you on sign-in or robot checks."""
        if FORBIDDEN_URL.search(page.url):
            job.state = "failed"
            job.message = "Stopped: the store opened a checkout or account page. Nothing was paid."
            raise RuntimeError("checkout page")
        deadline = time.time() + WAIT_FOR_YOU
        while NEEDS_YOU.search(_text(page)):
            if time.time() > deadline:
                job.state = "failed"
                job.message = "Stopped: the store still needs you (sign in, location or a check)."
                raise RuntimeError("needs you")
            job.state = "waiting_for_you"
            job.message = (
                "The store needs you in the AgentOS browser window: sign in, set your delivery "
                "location or complete its check. Adding continues by itself after that."
            )
            time.sleep(2.0)
        job.state = "adding"

    def _go(self, page: Any, url: str, job: CartJob) -> None:
        try:
            response = page.goto(url, wait_until="domcontentloaded", timeout=45_000)
            code = response.status if response is not None else 0
        except Exception as exc:  # Playwright raises on some refused responses
            code = -1 if "ERR_HTTP_RESPONSE_CODE_FAILURE" in str(exc) else 0
            if not code:
                raise
        if code == -1 or code in (403, 429):
            refused(job, code)
            raise RuntimeError("store refused the browser")
        page.wait_for_timeout(int(STEP_PAUSE * 2000))
        self._check(page, job)

    # -------------------------------------------------------------- Blinkit, Zepto

    def _quick_commerce(self, page: Any, item: CartItem, result: ItemResult, job: CartJob) -> None:
        url = item.url or _search_url(job.site, item.query)
        self._go(page, url, job)
        listings: list[str] = page.evaluate(_MARK_ADDS)
        if not listings:  # the store may still be loading
            page.wait_for_timeout(2500)
            self._check(page, job)
            listings = page.evaluate(_MARK_ADDS)
        index = best_listing(item, listings)
        if index is None:
            result.status, result.detail = "not_found", why_none(item, listings)
            return
        page.locator(f'[data-agentos-add="{index}"]').first.click(timeout=10_000)
        page.wait_for_timeout(int(STEP_PAUSE * 1000))
        self._check(page, job)
        if not self._in_cart(page, index):  # a slow store: press Add once more, then check
            add = page.locator(f'[data-agentos-add="{index}"]')
            if add.count() and add.first.is_visible():
                add.first.click(timeout=10_000)
                page.wait_for_timeout(int(STEP_PAUSE * 1500))
            if not self._in_cart(page, index):
                result.status = "failed"
                result.detail = "The store didn't take it into the cart; add it yourself"
                return
        added = 1
        for _ in range(item.quantity - 1):
            if not page.evaluate(_MARK_PLUS, index):
                break
            page.locator('[data-agentos-plus="1"]').first.click(timeout=5_000)
            page.evaluate(
                "() => document.querySelectorAll('[data-agentos-plus]')"
                ".forEach(e => e.removeAttribute('data-agentos-plus'))"
            )
            page.wait_for_timeout(int(STEP_PAUSE * 700))
            added += 1
        shown = page.evaluate(_CARD_QTY, index)
        if isinstance(shown, int) and shown > 0:
            added = shown  # what the store's counter says, not how often it was pressed
        result.status = "added"
        result.detail = f"{added} × {_first_line(listings[index])}"
        if added < item.quantity:
            result.detail += f" (add {item.quantity - added} more yourself)"

    def _in_cart(self, page: Any, index: int) -> bool:
        """After Add, a store shows a "- 1 +" counter on the product: proof it is in the cart."""
        for _ in range(3):
            if page.evaluate(_MARK_PLUS, index):
                page.evaluate(
                    "() => document.querySelectorAll('[data-agentos-plus]')"
                    ".forEach(e => e.removeAttribute('data-agentos-plus'))"
                )
                return True
            page.wait_for_timeout(1000)
        return False

    # -------------------------------------------------------------- Amazon

    def _amazon(self, page: Any, item: CartItem, result: ItemResult, job: CartJob) -> None:
        asin = _asin(item.url)
        if asin is None:
            self._go(page, _search_url("amazon_in", item.query), job)
            found: list[dict[str, Any]] = page.evaluate(_AMAZON_RESULTS)
            chosen = pick_listing(item, found)
            if chosen is None:
                result.status, result.detail = "not_found", f"No listing for “{item.query}”"
                return
            asin = str(chosen["asin"])
        self._go(page, f"https://www.amazon.in/dp/{asin}", job)
        title = page.locator("#productTitle").first.inner_text(timeout=10_000).strip()
        if not names_item(item, title):
            result.status = "not_found"
            result.detail = f"Not added: the product page is a different item ({title[:80]})"
            return
        price = listing_price(_amazon_price(page))
        reason = breaks_requirements(item, title, price)
        if reason:
            result.status, result.detail = "not_found", f"Not added: {reason}"
            return
        if item.quantity > 1 and page.locator("select#quantity").count():
            try:
                page.select_option("select#quantity", str(min(item.quantity, 10)))
            except Exception:
                pass  # some listings cap the quantity; one is still added
        button = _visible(page, _ADD_TO_CART)
        if button is None:
            result.status = "not_found"
            result.detail = (
                "Amazon shows no Add to Cart for this product right now (out of stock or only "
                "other sellers' offers); open the link to choose one"
            )
            return
        before = _cart_count(page)
        _press(page, button)
        page.wait_for_timeout(int(STEP_PAUSE * 1500))
        # Decline add-on offers (warranty, protection plans) if Amazon shows them. They never
        # block the item: it is already in the cart, and the cart check below confirms it.
        decline = _visible(page, _DECLINE_ADD_ONS)
        if decline is not None:
            try:
                _press(page, decline)
                page.wait_for_timeout(800)
            except Exception:
                pass
        self._check(page, job)
        if before is not None and (_cart_count(page) or 0) <= before:
            page.goto(CART_URLS["amazon_in"], wait_until="domcontentloaded", timeout=45_000)
            if (_cart_count(page) or 0) <= before:
                result.status, result.detail = "failed", "Amazon did not take it into the cart"
                return
        result.status, result.detail = "added", f"{item.quantity} × {title[:90]}"
        result.matched = title

    def _confirm_amazon_cart(self, page: Any, job: CartJob) -> None:
        """On the cart page, every item reported added must really be there."""
        try:
            text = page.locator("#sc-active-cart").first.inner_text(timeout=10_000)
        except Exception:
            text = ""
        for result in job.items:
            if result.status != "added" or not result.matched or not text:
                continue
            if match_score(result.matched, text) < 0.6:
                result.status = "failed"
                result.detail = (
                    f"Not in your cart after adding: {result.matched[:80]}; add it yourself"
                )

    def _open_cart(self, page: Any, job: CartJob) -> None:
        try:
            self._go(page, CART_URLS[job.site], job)
            if job.site != "amazon_in":  # the cart is a panel on these stores
                cart = page.get_by_text(re.compile(r"^(my cart|cart)$", re.IGNORECASE))
                if cart.count():
                    cart.first.click(timeout=5_000)
        except Exception:
            pass  # the items are added either way


def refused(job: CartJob, code: int) -> None:
    """The store turned the automated browser away: stop at once, with a way forward."""
    store = STORE_NAMES.get(job.site, "The store")
    why = f" (HTTP {code})" if code > 0 else ""
    job.state = "failed"
    job.message = (
        f"{store} refused the AgentOS browser{why}, so nothing was added. Use the item links"
        " to add them yourself, or pick Blinkit or Amazon to have AgentOS fill the cart."
    )


def _stopped(job: CartJob) -> bool:
    return job.state == "failed"


def _alive(context: Any) -> bool:
    try:
        return any(not page.is_closed() for page in context.pages)
    except Exception:
        return False


# Amazon's Add to Cart: a product page can hold several (some hidden, e.g. in a collapsed
# offer), so the first one shown is pressed, never just the first in the page.
_ADD_TO_CART = (
    "#add-to-cart-button",
    "input[name='submit.add-to-cart']",
    "#add-to-cart-button-ubb",
)
_DECLINE_ADD_ONS = (
    "#attachSiNoCoverage input",
    "#attachSiNoCoverage",
    "button:has-text('No Thanks')",
    "button:has-text('No thanks')",
    "input[aria-labelledby='attachSiNoCoverage-announce']",
)


def _visible(page: Any, selectors: tuple[str, ...]) -> Any | None:
    """The first element on show matching any of the selectors, or None."""
    for selector in selectors:
        try:
            found = page.locator(f"{selector} >> visible=true")
            if found.count():
                return found.first
        except Exception:
            continue
    return None


def _press(page: Any, element: Any) -> None:
    """Click it; if something covers it (a banner, a pop-up), click it directly instead."""
    try:
        element.scroll_into_view_if_needed(timeout=5_000)
        element.click(timeout=8_000)
    except Exception:
        element.evaluate("el => el.click()")


def _amazon_price(page: Any) -> str:
    """The product page's selling price text, or "" when it shows none."""
    for selector in (
        "#corePriceDisplay_desktop_feature_div .a-price .a-offscreen",
        "#corePrice_feature_div .a-price .a-offscreen",
        "#apex_desktop .a-price .a-offscreen",
    ):
        try:
            found = page.locator(selector)
            if found.count():
                return f"₹{found.first.text_content(timeout=3_000) or ''}".replace("₹₹", "₹")
        except Exception:
            continue
    return ""


def _cart_count(page: Any) -> int | None:
    """Amazon's cart badge number, or None when the page has no badge."""
    try:
        text = page.locator("#nav-cart-count").first.inner_text(timeout=3_000)
        return int(re.sub(r"\D", "", text) or 0)
    except Exception:
        return None


def _search_url(site: str, query: str) -> str:
    from urllib.parse import quote_plus

    q = quote_plus(query)
    return {
        "blinkit": f"https://blinkit.com/s/?q={q}",
        "zepto": f"https://www.zepto.com/search?query={q}",
        "amazon_in": f"https://www.amazon.in/s?k={q}",
    }[site]


def _asin(url: str | None) -> str | None:
    match = re.search(r"/(?:dp|gp/product)/([A-Z0-9]{10})(?:[/?]|$)", url or "")
    return match.group(1) if match else None


def _text(page: Any) -> str:
    try:
        return str(
            page.evaluate("() => (document.body && document.body.innerText || '').slice(0, 4000)")
        )
    except Exception:
        return ""


def _first_line(text: str) -> str:
    lines = [line.strip() for line in text.splitlines() if len(line.strip()) > 3]
    named = [line for line in lines if not re.match(r"^\d+\s*mins?$|^₹", line, re.IGNORECASE)]
    return (named or lines or [""])[0][:90]


def _short(exc: object) -> str:
    return str(exc).splitlines()[0][:200] if exc else "unknown error"
