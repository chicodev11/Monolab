import { expect, it } from "vitest";
import { neededBy } from "./addonNeeds";

const one = (fileName: string, ids: string[], needs: string[] = [], enabled = true) => ({ fileName, ids, needs, enabled });

it("names the add-ons that would be left without what they need", () => {
  const all = [one("vault.jar", ["vault"]), one("shop.jar", ["shop"], ["vault"]), one("off.jar.disabled", ["off"], ["vault"], false), one("chat.jar", ["chat"])];
  expect(neededBy(all, ["vault.jar"]).map((item) => item.fileName)).toEqual(["shop.jar"]);
  expect(neededBy(all, ["vault.jar", "shop.jar"])).toEqual([]);
  expect(neededBy(all, ["chat.jar"])).toEqual([]);
});

it("says nothing when another add-on gives the same thing", () => {
  const all = [one("vault.jar", ["vault"]), one("vault-fork.jar", ["vaultfork", "vault"]), one("shop.jar", ["shop"], ["vault"])];
  expect(neededBy(all, ["vault.jar"])).toEqual([]);
  expect(neededBy([one("vault.jar.disabled", ["vault"], [], false), one("shop.jar", ["shop"], ["vault"])], ["vault.jar.disabled"])).toEqual([]);
});
