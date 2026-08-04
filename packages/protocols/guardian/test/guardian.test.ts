import {
  type Change,
  flattenCapabilityTree,
  type Hex,
  type MossRuntime,
  Registry,
} from "@themoss/core";
import {
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionData,
  getAddress,
  toFunctionSelector,
} from "viem";
import { describe, expect, it, vi } from "vitest";
import {
  GUARDIAN_PROTOCOL_NAME,
  GUARDIAN_QUEST_ADDRESS,
  Guardian,
  guardianQuestAbi,
  MONAD_TESTNET_CHAIN_ID,
} from "../src/index.js";

const ACCOUNT = getAddress("0xcccccccccccccccccccccccccccccccccccccccc");
const CONTENT_HASH = `0x${"ab".repeat(32)}` as Hex;

function offlineRegistry(
  readContract: MossRuntime["client"]["readContract"] = vi.fn() as unknown as MossRuntime["client"]["readContract"],
) {
  const runtime = {
    rpcUrl: "http://offline",
    client: { readContract } as unknown as MossRuntime["client"],
  };
  return new Registry(runtime).use(Guardian);
}

describe("Guardian", () => {
  it("discovers and loads both Queries and the funding Capability", () => {
    const registry = offlineRegistry();

    expect(registry.discover({ protocol: GUARDIAN_PROTOCOL_NAME })).toEqual([
      expect.objectContaining({
        protocol: "guardian",
        method: "quest",
        kind: "query",
        category: "rewards",
      }),
      expect.objectContaining({
        protocol: "guardian",
        method: "questFunding",
        kind: "query",
        category: "rewards",
      }),
      expect.objectContaining({
        protocol: "guardian",
        method: "fundQuest",
        kind: "capability",
        verb: "supply",
        category: "rewards",
      }),
    ]);
    expect(
      registry.load([
        { protocol: "guardian", method: "quest" },
        { protocol: "guardian", method: "questFunding" },
        { protocol: "guardian", method: "fundQuest" },
      ]),
    ).toMatchObject([
      {
        kind: "query",
        params: { questId: { type: { type: "string" } } },
      },
      {
        kind: "query",
        params: { questId: { type: { type: "string" } } },
      },
      {
        kind: "capability",
        risk: ["fundOut"],
        params: {
          questId: { type: { type: "string" } },
          amount: { type: { type: "string" } },
        },
      },
    ]);
  });

  it("validates questId with the unsigned-integer parameter vocabulary", async () => {
    const registry = offlineRegistry();

    await expect(registry.action("guardian", "quest", ACCOUNT, { questId: "-1" })).rejects.toThrow(
      "invalid parameters",
    );
    await expect(registry.action("guardian", "quest", ACCOUNT, { questId: 1 })).rejects.toThrow(
      "invalid parameters",
    );
  });

  it("decodes and preserves every quests output", async () => {
    const readContract = vi.fn(async () => [CONTENT_HASH, "ipfs://guardian/1", true, 500n]);
    const registry = offlineRegistry(
      readContract as unknown as MossRuntime["client"]["readContract"],
    );

    await expect(registry.action("guardian", "quest", ACCOUNT, { questId: "1" })).resolves.toEqual({
      kind: "query",
      protocol: "guardian",
      method: "quest",
      data: {
        questId: "1",
        contentHash: CONTENT_HASH,
        metadataURI: "ipfs://guardian/1",
        active: true,
        totalFunded: "500",
      },
    });
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: GUARDIAN_QUEST_ADDRESS,
        functionName: "quests",
        args: [1n],
      }),
    );
  });

  it("projects questFunding from quests.totalFunded instead of calling another getter", async () => {
    const readContract = vi.fn(async () => [CONTENT_HASH, "ipfs://guardian/1", true, 750n]);
    const registry = offlineRegistry(
      readContract as unknown as MossRuntime["client"]["readContract"],
    );

    await expect(
      registry.action("guardian", "questFunding", ACCOUNT, { questId: "1" }),
    ).resolves.toEqual({
      kind: "query",
      protocol: "guardian",
      method: "questFunding",
      data: { questId: "1", totalFunded: "750" },
    });
    expect(readContract).toHaveBeenCalledTimes(1);
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ functionName: "quests", args: [1n] }),
    );
    expect(
      guardianQuestAbi.some((item) => "name" in item && String(item.name) === "questFunding"),
    ).toBe(false);
  });

  it("builds exactly one payable fundQuest transaction", async () => {
    const registry = offlineRegistry();
    const capability = await registry.action("guardian", "fundQuest", ACCOUNT, {
      questId: "1",
      amount: "0.25",
    });
    if (capability.kind !== "capability") throw new Error("expected Capability");

    const flattened = flattenCapabilityTree(capability);
    expect(flattened).toHaveLength(1);
    expect(flattened[0]?.transaction).toEqual({
      from: ACCOUNT,
      to: GUARDIAN_QUEST_ADDRESS,
      data: encodeFunctionData({
        abi: guardianQuestAbi,
        functionName: "fundQuest",
        args: [1n],
      }),
      value: "0x3782dace9d90000",
    });
    expect(flattened[0]?.transaction.data.slice(0, 10)).not.toBe(
      toFunctionSelector("questFunding(uint256)"),
    );
  });

  it("rejects zero funding before producing a transaction", async () => {
    const registry = offlineRegistry();

    await expect(
      registry.action("guardian", "fundQuest", ACCOUNT, { questId: "1", amount: "0" }),
    ).rejects.toThrow("invalid parameters");
  });

  it("maps ordered native funding and QuestFunded evidence into a Receipt", async () => {
    const registry = offlineRegistry();
    const capability = await registry.action("guardian", "fundQuest", ACCOUNT, {
      questId: "1",
      amount: "0.25",
    });
    if (capability.kind !== "capability") throw new Error("expected Capability");
    const native = {
      kind: "nativeTransfer",
      from: ACCOUNT,
      to: GUARDIAN_QUEST_ADDRESS,
      value: "250000000000000000",
    } satisfies Change;
    const funded = {
      kind: "event",
      address: GUARDIAN_QUEST_ADDRESS,
      topics: encodeEventTopics({
        abi: guardianQuestAbi,
        eventName: "QuestFunded",
        args: { questId: 1n, funder: ACCOUNT },
      }) as readonly Hex[],
      data: encodeAbiParameters([{ type: "uint256" }], [250000000000000000n]),
    } satisfies Change;

    const receipt = registry.parseReceipt(capability, [native, funded]);
    expect(receipt.outcome).toEqual({
      operation: "fundQuest",
      questId: "1",
      funder: ACCOUNT,
      amount: "250000000000000000",
    });
    expect(
      receipt.changes.map((change) => (change.kind === "change" ? change.change : undefined)),
    ).toEqual([native, funded]);
    expect(receipt.changes[0]).toMatchObject({
      text: `Native MON Transfer: 250000000000000000 from ${ACCOUNT} to Package(Guardian:GuardianQuest)`,
    });
  });

  it("exports the confirmed deployment and Monad Testnet chain constants", () => {
    expect(GUARDIAN_QUEST_ADDRESS).toBe("0x131DEbd042208A327841128e5800dd4a833032ab");
    expect(MONAD_TESTNET_CHAIN_ID).toBe(10143);
    expect(GUARDIAN_PROTOCOL_NAME).toBe("guardian");
  });
});
