import mongoose from "mongoose";

function isValidObjectId(value) {
  return mongoose.Types.ObjectId.isValid(value);
}

function toOptionalNumber(value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "number" && typeof value !== "string") return NaN;
  return String(value).trim() ? Number(value) : NaN;
}

function validateJournalInput(payload = {}) {
  payload = payload || {};
  const errors = [];
  const tradingAccount = String(payload.tradingAccount || "").trim();
  const tradingPlan = String(payload.tradingPlan || "").trim();
  const tradingStrategy = String(payload.tradingStrategy || "").trim();
  const confidenceBefore = toOptionalNumber(payload.confidenceBefore);
  const beforeTrading = String(payload.beforeTrading || "").trim();

  if (!tradingAccount) errors.push("Trading account is required.");
  if (tradingAccount && !isValidObjectId(tradingAccount)) {
    errors.push("Trading account is invalid.");
  }
  if (tradingPlan && !isValidObjectId(tradingPlan)) {
    errors.push("Trading plan is invalid.");
  }
  if (tradingStrategy && !isValidObjectId(tradingStrategy)) {
    errors.push("Trading strategy is invalid.");
  }
  if (
    confidenceBefore !== undefined &&
    (!Number.isFinite(confidenceBefore) || confidenceBefore < 1 || confidenceBefore > 10)
  ) {
    errors.push("Confidence before trading must be between 1 and 10.");
  }

  return {
    isValid: errors.length === 0,
    errors,
    data: {
      tradingAccount,
      ...(tradingPlan ? { tradingPlan } : {}),
      ...(tradingStrategy ? { tradingStrategy } : {}),
      psychology: {
        ...(beforeTrading ? { beforeTrading } : {}),
        ...(confidenceBefore !== undefined ? { confidenceBefore } : {}),
      },
    },
  };
}

function validateTradeInput(payload = {}) {
  payload = payload || {};
  const errors = [];
  const symbol = String(payload.symbol || "").trim().toUpperCase();
  const instrument = String(payload.instrument || "").trim().toLowerCase();
  const direction = String(payload.direction || "").trim().toLowerCase();
  const session = String(payload.session || "").trim();
  const targetMode =
    String(payload.targetMode || "").trim().toLowerCase() === "price"
      ? "price"
      : "rr";
  const sizingMode =
    String(payload.sizingMode || "").trim().toLowerCase() === "manual"
      ? "manual"
      : "auto";

  const entryPrice = toOptionalNumber(payload.entryPrice);
  const exitPrice = toOptionalNumber(payload.exitPrice);
  const stopLoss = toOptionalNumber(payload.stopLoss);
  const takeProfit = toOptionalNumber(payload.takeProfit);
  const lotSize = toOptionalNumber(payload.lotSize);
  const riskPercentage = toOptionalNumber(payload.riskPercentage);
  const plannedRR = toOptionalNumber(payload.plannedRR);
  const achievedRR = toOptionalNumber(payload.achievedRR);
  const profitLoss = toOptionalNumber(payload.profitLoss);
  const pips = toOptionalNumber(payload.pips);
  const status = String(payload.status || "Open").trim();
  const openedAt = payload.openedAt ? new Date(payload.openedAt) : new Date();
  const tradingAccount = String(payload.tradingAccount || "").trim();

  if (!symbol) errors.push("Symbol is required.");
  if (!["forex", "stocks", "crypto", "commodities", "indices", "others"].includes(instrument)) {
    errors.push("Instrument is required.");
  }
  if (!["long", "short"].includes(direction)) errors.push("Direction is required.");

  for (const [label, value] of Object.entries({
    "Entry price": entryPrice,
    "Stop loss": stopLoss,
    "Risk percentage": riskPercentage,
  })) {
    if (!Number.isFinite(value) || value <= 0) {
      errors.push(`${label} must be a finite number greater than zero.`);
    }
  }

  if (takeProfit !== undefined && !Number.isFinite(takeProfit)) {
    errors.push("Take profit must be a finite number.");
  }
  if (lotSize !== undefined && !Number.isFinite(lotSize)) {
    errors.push("Lot size must be a finite number.");
  }

  if (Number.isFinite(riskPercentage) && riskPercentage > 100) {
    errors.push("Risk percentage cannot exceed 100.");
  }

  if (targetMode === "rr") {
    if (!Number.isFinite(plannedRR) || plannedRR <= 0) {
      errors.push("Planned RR must be a finite number greater than zero.");
    }
    // Ignore placeholder takeProfit: 0 from the form while RR mode derives TP.
    if (!(Number.isFinite(takeProfit) && takeProfit > 0)) {
      // leave unset for calculator
    }
  } else if (!Number.isFinite(takeProfit) || takeProfit <= 0) {
    errors.push("Take profit must be a finite number greater than zero.");
  }

  if (sizingMode === "manual" && (!Number.isFinite(lotSize) || lotSize <= 0)) {
    errors.push("Lot size must be a finite number greater than zero.");
  }

  if (
    Number.isFinite(entryPrice) &&
    Number.isFinite(stopLoss) &&
    direction === "long" &&
    stopLoss >= entryPrice
  ) {
    errors.push("For a long trade, stop loss must be below entry.");
  }
  if (
    Number.isFinite(entryPrice) &&
    Number.isFinite(stopLoss) &&
    direction === "short" &&
    stopLoss <= entryPrice
  ) {
    errors.push("For a short trade, stop loss must be above entry.");
  }
  // Only validate TP geometry when a real take-profit was provided.
  if (Number.isFinite(takeProfit) && takeProfit > 0 && Number.isFinite(entryPrice)) {
    if (direction === "long" && takeProfit <= entryPrice) {
      errors.push("For a long trade, take profit must be above entry.");
    }
    if (direction === "short" && takeProfit >= entryPrice) {
      errors.push("For a short trade, take profit must be below entry.");
    }
  }

  if (status !== "Open" || exitPrice !== undefined || profitLoss !== undefined || achievedRR !== undefined || pips !== undefined || payload.closedAt) {
    errors.push("Create an open trade first, then use the close-trade action to record its result.");
  }
  if (!Number.isFinite(openedAt.getTime())) errors.push("Opened date is invalid.");
  if (tradingAccount && !isValidObjectId(tradingAccount)) errors.push("Trading account is invalid.");
  if (
    session &&
    !["Asian", "Sydney", "Tokyo", "London", "New York", "Custom"].includes(
      session,
    )
  ) {
    errors.push("Trading session is invalid.");
  }

  const orderType = String(payload.orderType || "market").trim().toLowerCase();
  if (
    payload.orderType !== undefined &&
    !["market", "limit", "stop", "stop_limit", "other"].includes(orderType)
  ) {
    errors.push("Order type is invalid.");
  }

  const strategyLabel = String(payload.strategyLabel || "").trim().slice(0, 120);
  const customSessionLabel = String(payload.customSessionLabel || "")
    .trim()
    .slice(0, 80);
  const setupPayload =
    payload.setup && typeof payload.setup === "object" ? payload.setup : {};
  const confluences = Array.isArray(setupPayload.confluences)
    ? setupPayload.confluences
        .map((item) => String(item || "").trim())
        .filter(Boolean)
        .slice(0, 12)
    : typeof setupPayload.confluences === "string"
      ? String(setupPayload.confluences)
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
          .slice(0, 12)
      : [];
  const higherTimeframeBias = String(setupPayload.higherTimeframeBias || "")
    .trim()
    .toLowerCase();
  if (
    higherTimeframeBias &&
    !["bullish", "bearish", "ranging", "unclear"].includes(higherTimeframeBias)
  ) {
    errors.push("Higher-timeframe bias is invalid.");
  }

  return {
    isValid: errors.length === 0,
    errors,
    data: {
      symbol,
      instrument,
      direction,
      entryPrice,
      ...(exitPrice !== undefined ? { exitPrice } : {}),
      stopLoss,
      ...(Number.isFinite(takeProfit) && takeProfit > 0 ? { takeProfit } : {}),
      ...(Number.isFinite(lotSize) && lotSize > 0 ? { lotSize } : {}),
      ...(Number.isFinite(lotSize) && lotSize > 0
        ? { requestedLotSize: lotSize, remainingLotSize: lotSize }
        : {}),
      riskPercentage,
      ...(Number.isFinite(plannedRR) && plannedRR > 0 ? { plannedRR } : {}),
      targetMode,
      sizingMode,
      ...(achievedRR !== undefined ? { achievedRR } : {}),
      ...(profitLoss !== undefined ? { profitLoss } : {}),
      ...(pips !== undefined ? { pips } : {}),
      status,
      ...(session ? { session } : {}),
      ...(customSessionLabel ? { customSessionLabel } : {}),
      orderType: ["market", "limit", "stop", "stop_limit", "other"].includes(
        orderType,
      )
        ? orderType
        : "market",
      ...(strategyLabel ? { strategyLabel } : {}),
      setup: {
        ...(higherTimeframeBias ? { higherTimeframeBias } : {}),
        marketStructure: String(setupPayload.marketStructure || "")
          .trim()
          .slice(0, 200),
        entryTimeframe: String(setupPayload.entryTimeframe || "")
          .trim()
          .slice(0, 20),
        analysisTimeframe: String(setupPayload.analysisTimeframe || "")
          .trim()
          .slice(0, 20),
        pointOfInterest: String(setupPayload.pointOfInterest || "")
          .trim()
          .slice(0, 200),
        entryConfirmation: String(setupPayload.entryConfirmation || "")
          .trim()
          .slice(0, 300),
        confluences,
        entryReason: String(setupPayload.entryReason || "").trim().slice(0, 1000),
        tradeThesis: String(setupPayload.tradeThesis || "").trim().slice(0, 2000),
      },
      openedAt,
      ...(tradingAccount ? { tradingAccount } : {}),
      ...(payload.closedAt ? { closedAt: new Date(payload.closedAt) } : {}),
      screenshots: Array.isArray(payload.screenshots) ? payload.screenshots : [],
      notes: String(payload.notes || "").trim(),
    },
  };
}

function validateCompleteJournalInput(payload = {}) {
  payload = payload || {};
  const errors = [];
  const afterTrading = String(payload.afterTrading || "").trim();
  const confidenceAfter = toOptionalNumber(payload.confidenceAfter);
  const biggestMistake = String(payload.biggestMistake || "").trim();
  const biggestWin = String(payload.biggestWin || "").trim();
  const lessonLearned = String(payload.lessonLearned || "").trim();
  const improvementsTomorrow = String(payload.improvementsTomorrow || "").trim();
  const overallThoughts = String(payload.overallThoughts || "").trim();
  const followedTradingPlan = payload.followedTradingPlan;
  const followedRiskManagement = payload.followedRiskManagement;
  const revengeTraded = payload.revengeTraded;
  const overTraded = payload.overTraded;
  const respectedStopLoss = payload.respectedStopLoss;

  if (
    confidenceAfter !== undefined &&
    (!Number.isFinite(confidenceAfter) || confidenceAfter < 1 || confidenceAfter > 10)
  ) {
    errors.push("Confidence after trading must be between 1 and 10.");
  }

  const booleanFields = {
    followedTradingPlan,
    followedRiskManagement,
    revengeTraded,
    overTraded,
    respectedStopLoss,
  };

  Object.entries(booleanFields).forEach(([key, value]) => {
    if (value !== undefined && typeof value !== "boolean") {
      errors.push(`${key} must be true or false.`);
    }
  });

  const disciplineFlags = [
    followedTradingPlan === true,
    followedRiskManagement === true,
    revengeTraded === false,
    overTraded === false,
    respectedStopLoss === true,
  ];
  const answeredFlags = [
    followedTradingPlan,
    followedRiskManagement,
    revengeTraded,
    overTraded,
    respectedStopLoss,
  ].filter((value) => typeof value === "boolean").length;
  const score =
    answeredFlags === 0
      ? undefined
      : Math.round((disciplineFlags.filter(Boolean).length / answeredFlags) * 100);

  return {
    isValid: errors.length === 0,
    errors,
    data: {
      psychology: {
        ...(afterTrading ? { afterTrading } : {}),
        ...(confidenceAfter !== undefined ? { confidenceAfter } : {}),
      },
      review: {
        ...(biggestMistake ? { biggestMistake } : {}),
        ...(biggestWin ? { biggestWin } : {}),
        ...(lessonLearned ? { lessonLearned } : {}),
        ...(improvementsTomorrow ? { improvementsTomorrow } : {}),
        ...(overallThoughts ? { overallThoughts } : {}),
      },
      discipline: {
        ...(typeof followedTradingPlan === "boolean" ? { followedTradingPlan } : {}),
        ...(typeof followedRiskManagement === "boolean"
          ? { followedRiskManagement }
          : {}),
        ...(typeof revengeTraded === "boolean" ? { revengeTraded } : {}),
        ...(typeof overTraded === "boolean" ? { overTraded } : {}),
        ...(typeof respectedStopLoss === "boolean" ? { respectedStopLoss } : {}),
        ...(score !== undefined ? { score } : {}),
      },
    },
  };
}

function validateCloseTradeInput(payload = {}) {
  payload = payload || {};
  const errors = [];
  const exitPrice = toOptionalNumber(payload.exitPrice);
  const profitLoss = toOptionalNumber(payload.profitLoss);
  const pips = toOptionalNumber(payload.pips);
  const achievedRR = toOptionalNumber(payload.achievedRR);
  const closedLotSize = toOptionalNumber(payload.closedLotSize);
  const status = String(payload.status || "Closed").trim();
  const notes = String(payload.notes || "").trim();
  const closedAt = payload.closedAt ? new Date(payload.closedAt) : new Date();
  const closeReason = String(payload.closeReason || "").trim();
  const exitFollowedPlan = String(payload.exitFollowedPlan || "").trim();
  const hitTakeProfit =
    payload.hitTakeProfit === undefined
      ? undefined
      : Boolean(payload.hitTakeProfit);
  const hitStopLoss =
    payload.hitStopLoss === undefined ? undefined : Boolean(payload.hitStopLoss);
  const isPartial = Boolean(payload.partialClose || payload.isPartialClose);

  if (!Number.isFinite(exitPrice) || exitPrice <= 0) {
    errors.push("Exit price must be greater than zero.");
  }
  if (!["Closed", "Breakeven", "Cancelled"].includes(status) && !isPartial) {
    errors.push("Close status is invalid.");
  }
  for (const [label, value] of Object.entries({
    "Profit/loss": profitLoss,
    Pips: pips,
    "Achieved RR": achievedRR,
    "Closed volume": closedLotSize,
  })) {
    if (value !== undefined && !Number.isFinite(value)) {
      errors.push(`${label} must be a finite number.`);
    }
  }
  if (
    closedLotSize !== undefined &&
    (!Number.isFinite(closedLotSize) || closedLotSize <= 0)
  ) {
    errors.push("Closed volume must be greater than zero.");
  }
  if (!Number.isFinite(closedAt.getTime())) errors.push("Closed date is invalid.");
  if (
    ["Cancelled", "Breakeven"].includes(status) &&
    ((profitLoss !== undefined && profitLoss !== 0) ||
      (achievedRR !== undefined && achievedRR !== 0))
  ) {
    errors.push(
      "Cancelled and breakeven trades must have zero profit/loss and achieved RR.",
    );
  }
  if (
    closeReason &&
    ![
      "take_profit",
      "stop_loss",
      "manual_plan",
      "manual_impulse",
      "time_based",
      "news",
      "broker_stop",
      "partial_then_runner",
      "other",
    ].includes(closeReason)
  ) {
    errors.push("Close reason is invalid.");
  }
  if (
    exitFollowedPlan &&
    !["yes", "partially", "no", "not_applicable"].includes(exitFollowedPlan)
  ) {
    errors.push("Exit plan adherence is invalid.");
  }

  return {
    isValid: errors.length === 0,
    errors,
    data: {
      exitPrice,
      status: isPartial ? "Open" : status,
      closedAt,
      isPartial,
      ...(profitLoss !== undefined ? { profitLoss } : {}),
      ...(pips !== undefined ? { pips } : {}),
      ...(achievedRR !== undefined ? { achievedRR } : {}),
      ...(closedLotSize !== undefined ? { closedLotSize } : {}),
      ...(notes ? { notes } : {}),
      ...(closeReason ? { closeReason } : {}),
      ...(exitFollowedPlan ? { exitFollowedPlan } : {}),
      ...(hitTakeProfit !== undefined ? { hitTakeProfit } : {}),
      ...(hitStopLoss !== undefined ? { hitStopLoss } : {}),
    },
  };
}

const REVIEW_EMOTIONS = new Set([
  "confident",
  "calm",
  "fearful",
  "anxious",
  "excited",
  "impatient",
  "frustrated",
  "greedy",
  "uncertain",
  "disciplined",
  "other",
]);

const REVIEW_ANSWERS = new Set(["yes", "partially", "no", "not_applicable", ""]);

function normalizeEmotionList(value) {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .map((item) => String(item || "").trim().toLowerCase())
        .filter((item) => REVIEW_EMOTIONS.has(item)),
    ),
  ].slice(0, 8);
}

function validateTradeReviewInput(payload = {}) {
  payload = payload || {};
  const errors = [];
  const skip = Boolean(payload.skip);
  const adherenceFields = [
    "followedTradingPlan",
    "respectedRisk",
    "followedStrategy",
    "enteredForRightReasons",
    "exitedAccordingToPlan",
    "impulsiveDecisions",
  ];

  const data = {
    skip,
    emotionsBefore: normalizeEmotionList(payload.emotionsBefore),
    emotionsDuring: normalizeEmotionList(payload.emotionsDuring),
    emotionsAfter: normalizeEmotionList(payload.emotionsAfter),
    customEmotion: String(payload.customEmotion || "").trim().slice(0, 80),
    whyEntered: String(payload.whyEntered || "").trim().slice(0, 1000),
    whyClosed: String(payload.whyClosed || "").trim().slice(0, 1000),
    whatWentWell: String(payload.whatWentWell || "").trim().slice(0, 1000),
    whatCouldImprove: String(payload.whatCouldImprove || "")
      .trim()
      .slice(0, 1000),
    lessonLearned: String(payload.lessonLearned || "").trim().slice(0, 1000),
    wouldTakeAgain: String(payload.wouldTakeAgain || "").trim().toLowerCase(),
    notes: String(payload.notes || "").trim().slice(0, 2000),
  };

  for (const field of adherenceFields) {
    const value = String(payload[field] || "").trim().toLowerCase();
    if (value && !REVIEW_ANSWERS.has(value)) {
      errors.push(`${field} is invalid.`);
    } else {
      data[field] = value;
    }
  }

  if (
    data.wouldTakeAgain &&
    !["yes", "no", "depends", ""].includes(data.wouldTakeAgain)
  ) {
    errors.push("wouldTakeAgain is invalid.");
  }

  return {
    isValid: errors.length === 0,
    errors,
    data,
  };
}

export {
  REVIEW_EMOTIONS,
  validateCloseTradeInput,
  validateCompleteJournalInput,
  validateJournalInput,
  validateTradeInput,
  validateTradeReviewInput,
};
