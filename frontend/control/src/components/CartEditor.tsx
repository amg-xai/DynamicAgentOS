// Every store cart approving a Food or Shopping result fills, before you approve it: the
// researched pick and everything else your goal named, each in the store that suits it
// (groceries in Blinkit, the rest in Amazon). Change how many, remove, or add items. Approving
// fills the carts with exactly this list; you still check out yourself.
import { useEffect, useState } from "react";
import type { Mission } from "@/api";
import {
  cartEditOf,
  fillsCart,
  loadCartBot,
  loadCartPlan,
  setCartEdit,
  type CartEditItem,
} from "@/lib/cartBot";
import { Button } from "@/ui";

const STORES: Record<string, string> = {
  blinkit: "Blinkit",
  amazon_in: "Amazon",
};
// Groceries go to Blinkit, everything else to Amazon (the server decides again on approval).
const GROCERY =
  /\b(milk|bread|eggs?|butter|cheese|curd|paneer|atta|flour|rice|dal|sugar|salt|tea|coffee|biscuits?|chips|oil|ghee|juice|water|fruits?|vegetables?|onions?|tomato(es)?|potato(es)?|soap|shampoo|detergent|toothpaste|snacks|noodles|maggi|masala|spices)\b/i;

export default function CartEditor({ mission }: { mission: Mission }) {
  const [reviewed, setReviewed] = useState<CartEditItem[] | null>(null);
  const [items, setItems] = useState<CartEditItem[] | null>(() =>
    cartEditOf(mission.id),
  );
  const [editing, setEditing] = useState(false);
  const [added, setAdded] = useState("");
  // Whether the cart bot can run here is asked once; the carts come from the server.
  const [, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    void loadCartBot().then(() => live && setReady(true));
    loadCartPlan(mission.id)
      .then((carts) => {
        if (!live) return;
        setReviewed(
          carts.flatMap((c) =>
            c.items.map((i) => ({
              name: i.name,
              quantity: Math.max(1, Math.min(i.quantity, 20)),
              site: c.site,
            })),
          ),
        );
      })
      .catch(() => live && setReviewed([]));
    return () => {
      live = false;
    };
  }, [mission.id]);
  if (!fillsCart(mission) || !reviewed?.length) return null;
  const list = items ?? reviewed;
  const edited = cartEditOf(mission.id) !== null;
  const update = (next: CartEditItem[]) => {
    setItems(next);
    setCartEdit(mission.id, next);
  };
  const add = () => {
    const name = added.trim().replace(/\s+/g, " ").slice(0, 80);
    if (!name || list.length >= 40) return;
    const site = GROCERY.test(name) ? "blinkit" : "amazon_in";
    update([...list, { name, quantity: 1, site }]);
    setAdded("");
  };
  const stores = [...new Set(list.map((i) => i.site ?? ""))];
  const total = list.reduce((n, i) => n + i.quantity, 0);
  const label = (site: string) => STORES[site] ?? (site || "Store");
  return (
    <div className="rounded-xl border border-white/10 bg-black/30 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-semibold text-slate-100">
          Your cart{stores.length > 1 ? "s" : ""}: {list.length} items, {total}{" "}
          packs
          {stores.length > 1 ? ` in ${stores.map(label).join(" and ")}` : ""}
          {edited ? " (edited by you)" : ""}
        </span>
        <Button
          className="ml-auto"
          onClick={() => setEditing(!editing)}
          aria-label="Edit the cart before approving"
        >
          {editing ? "Done" : "Edit cart"}
        </Button>
      </div>
      {!editing && (
        <ul className="mt-2 space-y-0.5 text-xs text-slate-400">
          {stores.map((site) => (
            <li key={site}>
              <span className="font-semibold text-slate-300">
                {label(site)}:
              </span>{" "}
              {list
                .filter((i) => (i.site ?? "") === site)
                .map((i) =>
                  i.quantity > 1 ? `${i.quantity} × ${i.name}` : i.name,
                )
                .join(", ")}
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <div className="mt-3 space-y-2">
          {list.map((item, index) => (
            <div
              key={`${item.name}-${index}`}
              className="flex items-center gap-2"
            >
              <span className="w-16 shrink-0 text-xs text-slate-500">
                {label(item.site ?? "")}
              </span>
              <span className="min-w-0 flex-1 truncate text-slate-200">
                {item.name}
              </span>
              <Button
                aria-label={`One less ${item.name}`}
                disabled={item.quantity <= 1}
                onClick={() =>
                  update(
                    list.map((x, i) =>
                      i === index ? { ...x, quantity: x.quantity - 1 } : x,
                    ),
                  )
                }
              >
                −
              </Button>
              <span className="w-6 text-center font-mono text-slate-100">
                {item.quantity}
              </span>
              <Button
                aria-label={`One more ${item.name}`}
                disabled={item.quantity >= 20}
                onClick={() =>
                  update(
                    list.map((x, i) =>
                      i === index ? { ...x, quantity: x.quantity + 1 } : x,
                    ),
                  )
                }
              >
                +
              </Button>
              <Button
                variant="danger"
                aria-label={`Remove ${item.name}`}
                disabled={list.length <= 1}
                onClick={() => update(list.filter((_, i) => i !== index))}
              >
                Remove
              </Button>
            </div>
          ))}
          <div className="flex items-center gap-2 pt-1">
            <input
              className="min-w-0 flex-1 rounded-lg border border-white/15 bg-black/40 px-3 py-2 text-slate-100 outline-none focus:border-cyan"
              placeholder="Add an item, e.g. phone case or coriander leaves"
              aria-label="Add an item"
              value={added}
              maxLength={80}
              onChange={(e) => setAdded(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") add();
              }}
            />
            <Button
              variant="primary"
              disabled={!added.trim() || list.length >= 40}
              onClick={add}
            >
              Add
            </Button>
          </div>
          <div className="flex items-center gap-3 text-xs text-slate-500">
            <span>
              Approving fills your cart{stores.length > 1 ? "s" : ""} with this
              list. Checking out is still yours.
            </span>
            {edited && (
              <button
                type="button"
                className="text-cyan hover:underline"
                onClick={() => {
                  setCartEdit(mission.id, null);
                  setItems(null);
                }}
              >
                Undo my changes
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
