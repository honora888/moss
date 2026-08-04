/** discover → load → query → action → simulate for GuardianQuest on Monad Testnet. */
import { createRuntime, flattenCapabilityTree, Registry } from "@themoss/core";
import * as guardian from "@themoss/protocol-guardian";
import { createTraceSimulator } from "@themoss/simulator";
import { getAddress } from "viem";

const rpcUrl = process.env.MONAD_RPC_URL?.trim();
if (!rpcUrl) throw new Error("MONAD_RPC_URL is required");
const configuredAccount = process.env.MOSS_ACCOUNT?.trim();
if (!configuredAccount) throw new Error("MOSS_ACCOUNT is required for Guardian simulation");
const account = getAddress(configuredAccount);
const amount = process.env.GUARDIAN_FUND_AMOUNT?.trim() || "0.001";

const runtime = await createRuntime({
  rpcUrl,
  expectedChainId: guardian.MONAD_TESTNET_CHAIN_ID,
});
const registry = new Registry(runtime).use(guardian);
const simulator = createTraceSimulator(runtime, {
  receipt: (capability, changes) => registry.parseReceipt(capability, changes),
});

console.log("1. discover", registry.discover({ protocol: guardian.GUARDIAN_PROTOCOL_NAME }));
console.log(
  "2. load",
  registry.load([
    { protocol: "guardian", method: "quest" },
    { protocol: "guardian", method: "questFunding" },
    { protocol: "guardian", method: "fundQuest" },
  ]),
);

const quest = await registry.action("guardian", "quest", account, { questId: "1" });
console.log("3. query guardian.quest", quest);
const funding = await registry.action("guardian", "questFunding", account, { questId: "1" });
console.log(
  "4. query guardian.questFunding (projection of quests.totalFunded; not a Solidity getter)",
  funding,
);

const capability = await registry.action("guardian", "fundQuest", account, {
  questId: "1",
  amount,
});
if (capability.kind !== "capability") throw new Error("expected a Capability");
console.log("5. action guardian.fundQuest", capability);
console.log("6. unsigned transaction", flattenCapabilityTree(capability)[0]?.transaction);

const outcome = await simulator.simulate(capability);
console.log("7. simulation", JSON.stringify(outcome, null, 2));
for (const result of outcome.results) {
  console.log("Receipt", result.receipt);
  console.log("Warnings", result.warnings);
}
if (outcome.halted || outcome.results.some(({ warnings }) => warnings.length > 0)) {
  console.error("Warnings present. Stop; do not sign.");
  process.exitCode = 1;
} else {
  console.log("Simulation succeeded. This example does not sign or broadcast.");
}
