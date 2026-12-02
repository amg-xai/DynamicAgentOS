import { describe, expect, it } from "vitest";
import { ingredientsFromGoal } from "./goalIngredients";

const catalogue = [
  { display: "onion", aliases: ["onions", "pyaz"] },
  { display: "spring onion", aliases: ["spring onions", "scallion"] },
  { display: "tomato", aliases: ["tomatoes", "tamatar"] },
  { display: "egg", aliases: ["eggs", "anda"] },
  { display: "paneer", aliases: ["cottage cheese"] },
  { display: "spinach", aliases: ["palak"] },
  { display: "rice", aliases: ["chawal", "basmati rice"] },
  { display: "potato", aliases: ["potatoes", "aloo"] },
];

describe("ingredients named in a goal", () => {
  it("finds catalogue items and aliases, in the order you wrote them, with quantities", () => {
    expect(ingredientsFromGoal("I have 4 eggs, 2 tomatoes and some palak. Suggest dinner for 2.", catalogue)).toEqual([
      "4 egg",
      "2 tomato",
      "spinach",
    ]);
    expect(ingredientsFromGoal("What can I make with 200 g paneer and aloo?", catalogue)).toEqual(["200 g paneer", "potato"]);
  });

  it("prefers the longer name and does not double count", () => {
    expect(ingredientsFromGoal("spring onions and basmati rice", catalogue)).toEqual(["spring onion", "rice"]);
    expect(ingredientsFromGoal("onion, onions, pyaz", catalogue)).toEqual(["onion"]);
  });

  it("matches whole words only, and nothing when nothing is named", () => {
    expect(ingredientsFromGoal("Breggsit price ricer", catalogue)).toEqual([]);
    expect(ingredientsFromGoal("Dinner from what I have", catalogue)).toEqual([]);
  });
});
