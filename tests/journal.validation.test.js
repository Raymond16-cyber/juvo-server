import assert from "node:assert/strict";
import { test } from "node:test";
import {
  validateTradeInput,
  validateCloseTradeInput,
  validateCompleteJournalInput,
  validateTradeReviewInput,
} from "../validations/journal.validation.js";

const trade = { symbol: "EURUSD", instrument: "forex", direction: "long", entryPrice: 1.1, stopLoss: 1.09, takeProfit: 1.12, lotSize: 1, riskPercentage: 1, plannedRR: 20 };

test("manual opening keeps the user's planned RR", () => {
  const result = validateTradeInput(trade);
  assert.equal(result.isValid, true);
  assert.equal(result.data.plannedRR, 20);
});

test("invalid numbers, dates and account identifiers are rejected before persistence", () => {
  for (const key of ["entryPrice", "stopLoss", "takeProfit", "lotSize", "riskPercentage", "plannedRR"]) {
    for (const value of [Infinity, "Infinity", NaN, true, [], {}, -1, 0]) {
      const input = { ...trade, [key]: value };
      if (key === "takeProfit") input.targetMode = "price";
      if (key === "lotSize") input.sizingMode = "manual";
      assert.equal(validateTradeInput(input).isValid, false, `${key}: ${value}`);
    }
  }
  assert.equal(validateTradeInput({ ...trade, openedAt: "not a date" }).isValid, false);
  assert.equal(validateTradeInput({ ...trade, tradingAccount: "invalid" }).isValid, false);
  assert.equal(validateTradeInput({ ...trade, riskPercentage: 101 }).isValid, false);
});

test("long and short protective levels are checked against entry", () => {
  assert.equal(validateTradeInput({ ...trade, stopLoss: trade.entryPrice }).isValid, false);
  assert.equal(validateTradeInput({ ...trade, direction: "short" }).isValid, false);
  assert.equal(validateTradeInput({ ...trade, direction: "short", stopLoss: 1.12, takeProfit: 1.09 }).isValid, true);
});

test("opening cannot bypass the close-trade balance workflow", () => {
  assert.equal(validateTradeInput({ ...trade, status: "Closed", profitLoss: 100 }).isValid, false);
  assert.equal(validateTradeInput({ ...trade, profitLoss: 100 }).isValid, false);
});

test("closing accepts zero RR but rejects nonfinite outcomes and inconsistent breakeven results", () => {
  assert.equal(validateCloseTradeInput({ exitPrice: 1.1, achievedRR: 0, profitLoss: 0 }).isValid, true);
  for (const key of ["profitLoss", "achievedRR", "pips"]) {
    assert.equal(validateCloseTradeInput({ exitPrice: 1.1, [key]: "NaN" }).isValid, false);
  }
  assert.equal(validateCloseTradeInput({ exitPrice: 1.1, closedAt: "invalid" }).isValid, false);
  assert.equal(validateCloseTradeInput({ exitPrice: 1.1, status: "Breakeven", profitLoss: 5 }).isValid, false);
});

test("discipline scores count answered questions rather than treating missing answers as failures", () => {
  assert.equal(validateCompleteJournalInput({ followedTradingPlan: true }).data.discipline.score, 100);
  assert.equal(validateCompleteJournalInput({ followedTradingPlan: true, revengeTraded: true }).data.discipline.score, 50);
  assert.equal(validateCompleteJournalInput({}).data.discipline.score, undefined);
});

test("trade create accepts setup, order type, strategy, and custom session", () => {
  const result = validateTradeInput({
    ...trade,
    orderType: "limit",
    strategyLabel: "London OB",
    session: "Custom",
    customSessionLabel: "Pre-London",
    setup: {
      higherTimeframeBias: "bullish",
      marketStructure: "BOS",
      pointOfInterest: "FVG",
      entryConfirmation: "MSS",
      confluences: ["liquidity sweep", "OB"],
      entryReason: "Discount reaction",
      tradeThesis: "Continuation into New York",
    },
  });
  assert.equal(result.isValid, true);
  assert.equal(result.data.orderType, "limit");
  assert.equal(result.data.strategyLabel, "London OB");
  assert.equal(result.data.session, "Custom");
  assert.equal(result.data.customSessionLabel, "Pre-London");
  assert.equal(result.data.setup.higherTimeframeBias, "bullish");
  assert.deepEqual(result.data.setup.confluences, ["liquidity sweep", "OB"]);
});

test("close workflow accepts partial closes and close metadata", () => {
  const result = validateCloseTradeInput({
    exitPrice: 1.105,
    partialClose: true,
    closedLotSize: 0.4,
    closeReason: "partial_then_runner",
    exitFollowedPlan: "yes",
    hitTakeProfit: false,
    hitStopLoss: false,
  });
  assert.equal(result.isValid, true);
  assert.equal(result.data.isPartial, true);
  assert.equal(result.data.status, "Open");
  assert.equal(result.data.closedLotSize, 0.4);
  assert.equal(result.data.closeReason, "partial_then_runner");
  assert.equal(result.data.exitFollowedPlan, "yes");
  assert.equal(result.data.hitTakeProfit, false);
});

test("close workflow rejects invalid close reason and plan adherence", () => {
  assert.equal(
    validateCloseTradeInput({
      exitPrice: 1.1,
      closeReason: "random_reason",
    }).isValid,
    false,
  );
  assert.equal(
    validateCloseTradeInput({
      exitPrice: 1.1,
      exitFollowedPlan: "maybe",
    }).isValid,
    false,
  );
});

test("trade review accepts emotions and adherence answers, and supports skip", () => {
  const result = validateTradeReviewInput({
    emotionsBefore: ["confident", "calm", "unknown"],
    emotionsDuring: ["impatient"],
    emotionsAfter: ["disciplined"],
    followedTradingPlan: "partially",
    respectedRisk: "yes",
    followedStrategy: "yes",
    enteredForRightReasons: "yes",
    exitedAccordingToPlan: "no",
    impulsiveDecisions: "yes",
    whyEntered: "Setup aligned with plan",
    whyClosed: "Closed early",
    lessonLearned: "Wait for planned exit",
    wouldTakeAgain: "depends",
  });
  assert.equal(result.isValid, true);
  assert.deepEqual(result.data.emotionsBefore, ["confident", "calm"]);
  assert.equal(result.data.followedTradingPlan, "partially");
  assert.equal(result.data.wouldTakeAgain, "depends");

  const skipped = validateTradeReviewInput({ skip: true });
  assert.equal(skipped.isValid, true);
  assert.equal(skipped.data.skip, true);
});
