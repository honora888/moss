import {
  type AddressValue,
  Capability,
  type Change,
  type Handle,
  type Hex,
  type InferParams,
  type ParamsSpec,
  PositiveDecimalString,
  Protocol,
  Query,
  Receipt,
  type ReceiptResult,
  UnsignedIntegerString,
} from "@themoss/core";
import { decodeEventLog, parseUnits } from "viem";
import { guardianQuestAbi } from "./abis/guardian-quest.js";

export const GUARDIAN_PROTOCOL_NAME = "guardian";
export const MONAD_TESTNET_CHAIN_ID = 10143;
export const GUARDIAN_QUEST_ADDRESS: AddressValue = "0x131DEbd042208A327841128e5800dd4a833032ab";

const questParams = {
  questId: {
    type: UnsignedIntegerString,
    description: "Guardian Quest identifier to read or fund.",
  },
} satisfies ParamsSpec;

const fundQuestParams = {
  ...questParams,
  amount: {
    type: PositiveDecimalString,
    description: "Human-readable native MON amount to fund; MON uses 18 decimals.",
  },
} satisfies ParamsSpec;

export type GuardianQuestData = {
  questId: string;
  contentHash: Hex;
  metadataURI: string;
  active: boolean;
  totalFunded: string;
};

export type GuardianFundingOutcome = {
  operation: "fundQuest";
  questId: string;
  funder: AddressValue;
  amount: string;
};

@Protocol({
  name: GUARDIAN_PROTOCOL_NAME,
  category: "rewards",
  description: "Read and fund Chain Security Cultivation GuardianQuests on Monad Testnet.",
  contracts: {
    guardianQuest: { abi: guardianQuestAbi, addr: GUARDIAN_QUEST_ADDRESS },
  },
  labels: { GuardianQuest: GUARDIAN_QUEST_ADDRESS },
})
export class Guardian {
  declare guardianQuest: Handle<typeof guardianQuestAbi>;

  @Query({
    intent: "Read a Guardian Quest",
    params: questParams,
    tags: ["quest"],
  })
  async quest(params: InferParams<typeof questParams>): Promise<GuardianQuestData> {
    return this.#readQuest(params.questId);
  }

  @Query({
    intent: "Read the current tracked funding balance of a Guardian Quest",
    params: questParams,
    tags: ["quest", "funding"],
  })
  async questFunding(params: InferParams<typeof questParams>) {
    // Logical Moss projection: GuardianQuest has no questFunding(uint256) getter.
    const { questId, totalFunded } = await this.#readQuest(params.questId);
    return { questId, totalFunded };
  }

  @Capability<Guardian, typeof fundQuestParams>({
    intent: "Fund a Guardian Quest with native MON",
    verb: "supply",
    params: fundQuestParams,
    receipt: "fundQuestReceipt",
    risk: ["fundOut"],
    tags: ["quest", "funding"],
  })
  async fundQuest(params: InferParams<typeof fundQuestParams>) {
    return [
      this.guardianQuest.fundQuest([BigInt(params.questId)], {
        value: parseUnits(params.amount, 18),
      }),
    ];
  }

  @Receipt()
  fundQuestReceipt(changes: readonly Change[]): ReceiptResult<GuardianFundingOutcome> {
    let funding: GuardianFundingOutcome | undefined;
    let fundingIndex: number | undefined;
    let native: Extract<Change, { kind: "nativeTransfer" }> | undefined;
    let nativeIndex: number | undefined;

    const parsed = changes.map((change, index) => {
      if (change.kind === "nativeTransfer") {
        if (native) throw new Error("Guardian fundQuest emitted multiple native transfers");
        native = change;
        nativeIndex = index;
        return {
          kind: "change" as const,
          change,
          data: { operation: "nativeTransfer", value: change.value },
          text: `Native MON Transfer: ${change.value} from ${change.from} to ${change.to}`,
        };
      }

      if (change.address.toLowerCase() !== GUARDIAN_QUEST_ADDRESS.toLowerCase()) {
        throw new Error(`Unexpected Change: ${change.address} emitted a non-Guardian event`);
      }
      let event: ReturnType<typeof decodeEventLog<typeof guardianQuestAbi>>;
      try {
        event = decodeEventLog({
          abi: guardianQuestAbi,
          topics: change.topics as [Hex, ...Hex[]],
          data: change.data,
          strict: true,
        });
      } catch {
        throw new Error("Unexpected Change: GuardianQuest emitted an unsupported event");
      }
      if (event.eventName !== "QuestFunded" || funding) {
        throw new Error(`Unexpected Change: GuardianQuest emitted ${event.eventName}`);
      }
      funding = {
        operation: "fundQuest",
        questId: event.args.questId.toString(),
        funder: event.args.funder,
        amount: event.args.amount.toString(),
      };
      fundingIndex = index;
      return {
        kind: "change" as const,
        change,
        data: funding,
        text: `Guardian Quest Funded: Quest ${funding.questId} received ${funding.amount} from ${funding.funder}`,
      };
    });

    if (!funding || !native || nativeIndex === undefined || fundingIndex === undefined) {
      throw new Error(
        "Guardian fundQuest Receipt requires QuestFunded and native transfer Changes",
      );
    }
    if (
      native.to.toLowerCase() !== GUARDIAN_QUEST_ADDRESS.toLowerCase() ||
      native.from.toLowerCase() !== funding.funder.toLowerCase() ||
      native.value !== funding.amount
    ) {
      throw new Error("Guardian fundQuest event differs from its native transfer");
    }
    if (nativeIndex >= fundingIndex) {
      throw new Error("Guardian fundQuest native transfer must precede QuestFunded");
    }
    return {
      kind: "receipt",
      outcome: funding,
      text: `Guardian Quest Funded: Quest ${funding.questId} received ${funding.amount} from ${funding.funder}`,
      changes: parsed,
    };
  }

  async #readQuest(questId: string): Promise<GuardianQuestData> {
    const [contentHash, metadataURI, active, totalFunded] = await this.guardianQuest.read.quests([
      BigInt(questId),
    ]);
    return {
      questId,
      contentHash,
      metadataURI,
      active,
      // Current tracked contract balance; administrative withdrawals can reduce it.
      totalFunded: totalFunded.toString(),
    };
  }
}
