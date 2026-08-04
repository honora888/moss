// ABI origin: GuardianQuest deployment interface supplied and confirmed for this integration
// on 2026-08-04. This intentionally contains only the required Guardian surface.
import { parseAbi } from "viem";

export const guardianQuestAbi = parseAbi([
  "function quests(uint256 questId) view returns (bytes32 contentHash, string metadataURI, bool active, uint256 totalFunded)",
  "function fundQuest(uint256 questId) payable",
  "event QuestFunded(uint256 indexed questId, address indexed funder, uint256 amount)",
  "error InvalidFundingAmount()",
  "error QuestNotFound(uint256 questId)",
  "error QuestInactive(uint256 questId)",
]);
