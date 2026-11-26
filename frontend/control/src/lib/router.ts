// Tiny hash router: #/screen/param?query. No server routes needed under /app/control/.
import { useEffect, useState } from "react";

export interface Route {
  screen: string;
  param: string | null;
  query: URLSearchParams;
}

function parse(): Route {
  const hash = window.location.hash.replace(/^#\/?/, "");
  const [path, search = ""] = hash.split("?", 2);
  const [screen = "command", param = null] = path.split("/").filter(Boolean);
  return { screen: screen || "command", param: param ? decodeURIComponent(param) : null, query: new URLSearchParams(search) };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const onChange = () => setRoute(parse());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export function go(screen: string, param?: string | null, query?: Record<string, string>) {
  let hash = `#/${screen}`;
  if (param) hash += `/${encodeURIComponent(param)}`;
  if (query && Object.keys(query).length) hash += `?${new URLSearchParams(query).toString()}`;
  window.location.hash = hash;
}
