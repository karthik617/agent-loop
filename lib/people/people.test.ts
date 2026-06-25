import { describe, it, expect } from "vitest";
import { computeBond, downgrade, BOND_ORDER } from "./people";
import { ZERO_DEEDS } from "../db/schema";

describe("computeBond", () => {
  it("starts at newcomer and grows with chats", () => {
    expect(computeBond({ ...ZERO_DEEDS, chats: 1 })).toBe("newcomer");
    expect(computeBond({ ...ZERO_DEEDS, chats: 3 })).toBe("friend");
    expect(computeBond({ ...ZERO_DEEDS, chats: 8 })).toBe("regular");
  });

  it("treats funding as the strongest signal", () => {
    expect(computeBond({ ...ZERO_DEEDS, coffees: 1 })).toBe("patron");
    expect(computeBond({ ...ZERO_DEEDS, buses: 3 })).toBe("legend");
  });
});

describe("downgrade", () => {
  it("drops one bond level and floors at newcomer", () => {
    expect(downgrade("legend")).toBe("patron");
    expect(downgrade("friend")).toBe("newcomer");
    expect(downgrade("newcomer")).toBe("newcomer");
  });

  it("uses a well-ordered ladder", () => {
    expect(BOND_ORDER[0]).toBe("newcomer");
    expect(BOND_ORDER.at(-1)).toBe("legend");
  });
});
