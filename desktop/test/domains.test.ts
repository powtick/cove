import { describe, expect, test } from "bun:test";
import { DomainStore } from "../src/main/domains";
import { FP, fakeVault, HUB, memoryFile, OTHER_FP, SECRET } from "./hub-fakes";

const entry = { hub_id: HUB, name: "Studio", addrs: ["a:1", "b:1"], fingerprint: FP };
const WHO = { client_id: "client-1" };

describe("domain store", () => {
  test("a working address survives restart for its hub and key only, until withdrawn", () => {
    const file = memoryFile();
    const first = new DomainStore(file, fakeVault());
    first.add(entry);
    const target = { addr: "b:1", fingerprint: FP };
    first.remember(HUB, target);
    const store = new DomainStore(file, fakeVault());
    expect(store.routes(entry).preferred).toBe("b:1");
    expect(store.routes({ ...entry, hub_id: "elsewhere" }).preferred).toBeUndefined();
    expect(store.routes({ ...entry, fingerprint: OTHER_FP }).preferred).toBeUndefined();
    store.setAddrs(HUB, []);
    store.add({ ...entry, name: "New name" });
    expect(store.routes(entry).preferred).toBe("b:1");
    store.setAddrs(HUB, ["a:1"]);
    store.remember(HUB, target);
    store.setAddrs(HUB, entry.addrs);
    expect(store.routes(entry).preferred).toBeUndefined();
    store.remember(HUB, target);
    const changed = { ...entry, fingerprint: OTHER_FP };
    store.add(changed);
    store.remember(HUB, target);
    expect(store.routes(changed).preferred).toBeUndefined();
    expect(file.text).not.toContain("last_addr");
  });

  test("the credential is sealed on disk and absent from what the list gives", async () => {
    const file = memoryFile();
    const store = new DomainStore(file, fakeVault());
    store.add(entry);
    await store.saveCredential(HUB, SECRET, WHO);
    expect(file.text).not.toContain(SECRET);
    expect(file.text).toContain("sealed:");
    expect(JSON.stringify(store.list())).not.toContain(SECRET);
    expect(store.list()).toEqual([{ ...entry, signed_in: true, credential_unreadable: false }]);
    expect(store.credential(HUB)).toBe(SECRET);
    expect(store.clientId(HUB)).toBe("client-1");
  });

  test("a new run reads the list back, credential and client id included", async () => {
    const file = memoryFile();
    const first = new DomainStore(file, fakeVault());
    first.add(entry);
    await first.saveCredential(HUB, SECRET, WHO);
    const again = new DomainStore(memoryFile(file.text), fakeVault());
    await again.ready;
    expect(again.credential(HUB)).toBe(SECRET);
    expect(again.clientId(HUB)).toBe("client-1");
  });

  test("a credential that cannot be opened counts as none", async () => {
    const file = memoryFile();
    const store = new DomainStore(file, fakeVault());
    store.add(entry);
    await store.saveCredential(HUB, SECRET, WHO);
    const elsewhere = new DomainStore(memoryFile(file.text?.replace("sealed:", "other:") ?? null), fakeVault());
    await elsewhere.ready;
    // Signed out as far as the window can tell, and marked as an unreadable credential.
    expect(elsewhere.get(HUB)).toMatchObject({ signed_in: false, credential_unreadable: true });
    expect(elsewhere.credential(HUB)).toBeUndefined();
  });

  test("without a keychain the credential lasts until the app quits and is never written", async () => {
    const file = memoryFile();
    const store = new DomainStore(file, fakeVault(false));
    store.add(entry);
    await store.saveCredential(HUB, SECRET, WHO);
    expect(store.credential(HUB)).toBe(SECRET);
    expect(store.get(HUB)?.signed_in).toBe(true);
    expect(file.text).not.toContain(SECRET);
    expect(new DomainStore(memoryFile(file.text), fakeVault(false)).credential(HUB)).toBeUndefined();
  });

  test("a different fingerprint for the same hub drops the credential; the same one keeps it", async () => {
    const store = new DomainStore(memoryFile(), fakeVault());
    store.add(entry);
    await store.saveCredential(HUB, SECRET, WHO);
    store.add({ ...entry, name: "Studio 2", addrs: ["c:1"] });
    expect(store.credential(HUB)).toBe(SECRET);
    expect(store.get(HUB)).toMatchObject({ name: "Studio 2", addrs: ["c:1"] });
    store.add({ ...entry, fingerprint: OTHER_FP });
    expect(store.credential(HUB)).toBeUndefined();
    expect(store.clientId(HUB)).toBe("client-1");
    expect(store.get(HUB)).toMatchObject({ signed_in: false });
  });

  test("new addresses keep the fingerprint; remove forgets it all", async () => {
    const file = memoryFile();
    const store = new DomainStore(file, fakeVault());
    store.add(entry);
    await store.saveCredential(HUB, SECRET, WHO);
    store.setAddrs(HUB, ["z:9"]);
    expect(store.get(HUB)).toMatchObject({ addrs: ["z:9"], fingerprint: FP });
    store.remove(HUB);
    expect(store.list()).toEqual([]);
    expect(file.text).not.toContain(HUB);
  });

  test("a list that does not parse starts empty", () => {
    for (const text of ["{", '{"version":2,"domains":[]}', '{"version":1,"domains":[{"hub_id":""}]}']) {
      expect(new DomainStore(memoryFile(text), fakeVault()).list()).toEqual([]);
    }
  });
});

test("a domain announcement can change just the policy without replacing credentials", async () => {
  const file = memoryFile();
  const store = new DomainStore(file, fakeVault());
  store.add(entry);
  await store.saveCredential(HUB, SECRET, WHO);
  store.setAddrs(HUB, entry.addrs, true);
  const again = new DomainStore(file, fakeVault());
  await again.ready;
  expect(again.routes(again.get(HUB)!).lan_first).toBe(true);
  expect(again.credential(HUB)).toBe(SECRET);
  again.setAddrs(HUB, entry.addrs);
  expect(again.get(HUB)?.lan_first).toBeUndefined();
});
