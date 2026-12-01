// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useTheme } from "./theme";

afterEach(() => localStorage.clear());

it("follows a theme change made in the research site (another tab)", () => {
  const { result } = renderHook(() => useTheme());
  act(() => {
    localStorage.setItem("agentos.theme", "light");
    window.dispatchEvent(new StorageEvent("storage", { key: "agentos.theme", newValue: "light" }));
  });
  expect(result.current.mode).toBe("light");
  expect(document.documentElement.dataset.theme).toBe("light");
});
